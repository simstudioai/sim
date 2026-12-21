/**
 * Memories imported on real PostgreSQL into a worker over HTTP. The worker is made up, but keeps
 * memories and deleted IDs and decides as the real one does, so a wrong ID or a wrong order ends in
 * a wrong memory and not in a wrong call.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { db } from '@sim/db'
import {
  member,
  outboxEvent,
  sourceImport,
  sourceImportItem,
  sourceImportRun,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const worker = vi.hoisted(() => ({ url: '', failures: 0 }))
const chat = vi.hoisted(() => ({ withheld: false }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/mothership/server/agent-url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/server/agent-url')>()),
  getMothershipBaseURL: async () => {
    if (worker.failures-- > 0) throw new Error('No worker could be chosen')
    return worker.url
  },
}))
vi.mock('@/lib/permission-groups/resolve.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/permission-groups/resolve.server')>()
  return {
    ...actual,
    getUserPermissionConfigForOrganization: async (
      ...args: Parameters<typeof actual.getUserPermissionConfigForOrganization>
    ) => {
      const config = await actual.getUserPermissionConfigForOrganization(...args)
      return chat.withheld ? { ...DEFAULT_PERMISSION_GROUP_CONFIG, hideCopilot: true } : config
    },
  }
})
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))
vi.mock('@/lib/glean/import/dispatch', () => ({ dispatchRun: async () => {} }))

import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import {
  addPerson,
  FakeGlean,
  importOf,
  itemsOf,
  runRow,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import type { GleanImportRunTrigger } from '@/lib/glean/import/ledger'
import { memoryKind } from '@/lib/glean/import/memories/store'
import { readReport } from '@/lib/glean/import/report'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import { changeSelection } from '@/lib/glean/import/selection'
import { saveSettings } from '@/lib/glean/import/settings'
import type { GleanImportPerson } from '@/lib/glean/import/writer'
import type { GleanMemoryItem } from '@/lib/glean/types'
import { addMember, ago, HOUR_MS } from '@/lib/meetings/fixtures.test-helpers'
import { MemoryImportInput } from '@/lib/mothership/generated/memory-import'
import { MEMORY_CLEANUP_EVENT } from '@/lib/mothership/memories/cleanup-event'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'

withGleanFixtures()

interface Memory {
  owner: string
  text: string
  by: string
  revision: number
  isDeleted: boolean
}

class FakeWorker {
  memories = new Map<string, Memory>()
  requests: MemoryImportInput[] = []
  isOff = false
  /** Run as a call arrives, before anything is decided. */
  onCall: (request: MemoryImportInput) => void | Promise<void> = () => {}
  /** Answers with this instead, having done nothing. */
  refuse?: () => { status: number; body: object } | undefined
  /** Does the work, then drops the connection. */
  losesAnswers = false
  private server?: Server

  async start() {
    this.server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const input = MemoryImportInput.parse(JSON.parse(Buffer.concat(chunks).toString()))
      this.requests.push(input)
      await this.onCall(input)
      const reply = (status: number, body: object) =>
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      const refusal = this.refuse?.()
      if (refusal) return reply(refusal.status, refusal.body)
      const result = this.isOff ? { outcome: 'off', revision: null } : this.decide(input)
      if (this.losesAnswers) return request.socket.destroy()
      reply(200, result)
    })
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  stop() {
    this.server?.closeAllConnections()
    return new Promise((resolve) => this.server?.close(resolve))
  }

  private decide(input: MemoryImportInput) {
    const { recordId, userId, organizationId, source } = input
    const by = `${source.connector}:${source.document}`
    const found = this.memories.get(recordId)
    if (found?.isDeleted) return { outcome: 'deleted', revision: null }
    const text = input.action === 'save' ? input.document.content : null
    if (!found) {
      if (text === null) return { outcome: 'removed', revision: null }
      const owner = `${organizationId}/${userId}`
      this.memories.set(recordId, { owner, text, by, revision: 1, isDeleted: false })
      return { outcome: 'saved', revision: 1 }
    }
    if (found.by !== by) return { outcome: 'kept_sim_version', revision: found.revision }
    if (text === null) {
      found.isDeleted = true
      return { outcome: 'removed', revision: null }
    }
    if (found.text === text) return { outcome: 'unchanged', revision: found.revision }
    found.text = text
    found.revision++
    return { outcome: 'saved', revision: found.revision }
  }

  /** What the person has, as their agent would see it. */
  of({ organizationId, userId }: GleanImportPerson) {
    return [...this.memories.values()]
      .filter(({ owner, isDeleted }) => owner === `${organizationId}/${userId}` && !isDeleted)
      .map(({ text }) => text)
      .sort()
  }

  byText(text: string): Memory {
    const memory = [...this.memories.values()].find((candidate) => candidate.text === text)
    if (!memory) throw new Error(`No memory says ${text}`)
    return memory
  }
}

let memory: FakeWorker
let glean: FakeGlean

beforeEach(async () => {
  await db.delete(sourceImport)
  await db.delete(outboxEvent).where(eq(outboxEvent.eventType, MEMORY_CLEANUP_EVENT))
  await memory?.stop()
  memory = new FakeWorker()
  worker.url = await memory.start()
  glean = new FakeGlean()
  chat.withheld = false
  worker.failures = 0
  wiring.source = glean
  wiring.kinds = [{ ...memoryKind, isAvailable: async () => true }]
})
afterAll(() => memory.stop())

const topic = (name: string, text: string): GleanMemoryItem => ({
  kind: 'memory',
  externalId: `entry#${name}`,
  versionKey: text,
  title: name,
  ownedByCaller: true,
  updatedAt: new Date(),
  entryId: 'entry',
  name,
  text,
})

async function work(runId: string) {
  for (let slice = 0; slice < 10; slice++) {
    await db
      .update(sourceImportRun)
      .set({ progress: sql`${sourceImportRun.progress} - 'resumeAt'` })
      .where(eq(sourceImportRun.id, runId))
    if ((await workOnRun(runId)).next === 'nothing') break
  }
  return runRow(runId)
}
async function run(person: GleanImportPerson, trigger: GleanImportRunTrigger = 'manual') {
  const { run } = await startRun(person, trigger)
  return work(run.id)
}

/** Makes what was sent look sent this long ago. */
const age = (minutes: number) =>
  db.execute(sql`UPDATE source_import_item SET extra_objects = (
    SELECT coalesce(jsonb_agg(jsonb_set(note, '{object,revision}', to_jsonb(to_char(
      (note -> 'object' ->> 'revision')::timestamptz AT TIME ZONE 'UTC' - make_interval(mins => ${minutes}::int),
      'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))), '[]'::jsonb)
    FROM jsonb_array_elements(extra_objects) AS note)`)

/** Lists twice, far enough apart, so that what Glean no longer has counts as deleted. */
async function listTwice(person: GleanImportPerson) {
  await run(person, 'preview')
  await ageGone(16)
}
const ageGone = (minutes: number) =>
  db
    .update(sourceImportItem)
    .set({ goneAt: sql`${sourceImportItem.goneAt} - make_interval(mins => ${minutes}::int)` })

const item = async (person: GleanImportPerson, name: string) =>
  (await itemsOf(person))[`entry#${name}`]
const tick = async (person: GleanImportPerson, name: string, selected: boolean) =>
  changeSelection(person, { items: [{ id: (await item(person, name)).id, selected }] })
const section = async (person: GleanImportPerson) =>
  (await readReport(person)).sections.find(({ section }) => section === 'memory')
const calls = () => memory.requests.map(({ action }) => action)

/**
 * Lets calls through, but not their answers, and has the run end as if its worker had died. It ends
 * once all of its calls have arrived: sooner, those not approved yet would never be sent.
 */
async function runAndDie(person: GleanImportPerson, callCount = 1) {
  const expected = memory.requests.length + callCount
  const arrived = createDeferred<void>()
  memory.losesAnswers = true
  memory.onCall = async () => {
    if (memory.requests.length === expected) arrived.resolve()
    await arrived.promise
    await db
      .update(sourceImportRun)
      .set({ status: 'failed', completedAt: new Date() })
      .where(eq(sourceImportRun.status, 'running'))
  }
  await run(person)
  memory.losesAnswers = false
  memory.onCall = () => {}
}

describe('saving', () => {
  it('brings each memory once, follows Glean, and calls for nothing that has not changed', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person, 'preview')
    expect(memory.requests).toEqual([])

    await run(person)
    expect(memory.of(person)).toEqual(['At 8', 'Tea'])
    expect(await section(person)).toMatchObject({ found: 2, imported: 2, waiting: 0, failed: 0 })
    expect((await importOf(person)).importedCount).toBe(2)

    glean.items[0] = topic('Likes', 'Coffee')
    await run(person)
    expect(memory.of(person)).toEqual(['At 8', 'Coffee'])
    expect(calls()).toEqual(['save', 'save', 'save'])
    expect(await item(person, 'Likes')).toMatchObject({
      status: 'imported',
      simObjectType: 'memory',
      simRevision: '2',
      extraObjects: [],
    })
  })

  it('brings what Glean learned only once the person ticks it, by itself or with the rest', async () => {
    const person = await addPerson({ withWorkspace: false })
    const learned = (name: string, text: string) => ({
      ...topic(name, text),
      isLearned: true,
      startsUnticked: true,
    })
    glean.items = [
      topic('Likes', 'Tea'),
      learned('Role', 'An engineer'),
      learned('Team', 'Harbour'),
    ]
    await run(person)
    expect(memory.of(person)).toEqual(['Tea'])

    await tick(person, 'Role', true)
    glean.items[1] = learned('Role', 'A lead engineer')
    await run(person)
    expect(memory.of(person)).toEqual(['A lead engineer', 'Tea'])

    await changeSelection(person, {
      sections: [{ section: 'memory', mode: 'all_except_excluded' }],
    })
    await run(person)
    expect(memory.of(person)).toEqual(['A lead engineer', 'Harbour', 'Tea'])
  })

  it('tells what the person said from what Glean or a tool concluded', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [
      topic('Likes', 'Tea'),
      { ...topic('Profile', 'An engineer'), isLearned: true },
      { ...topic('Style', 'Brief'), savedBy: 'Cursor' },
    ]
    await run(person)
    const sent = memory.requests.flatMap((request) =>
      request.action === 'save' ? [request.document] : []
    )
    expect(
      Object.fromEntries(
        sent.map(({ content, status, sources }) => [content, [status, sources[0].coverage]])
      )
    ).toEqual({
      Tea: ['assertion', 'Saved by the person in Glean.'],
      'An engineer': ['inference', 'Learned by Glean.'],
      Brief: ['inference', 'Saved by Cursor through Glean.'],
    })
  })

  it('sends the whole name of a memory, and no title for one without a name', async () => {
    const person = await addPerson({ withWorkspace: false })
    const longName = 'n'.repeat(250)
    glean.items = [
      { ...topic(longName, 'Tea'), title: longName.slice(0, 200) },
      { ...topic('Text', 'At 8'), title: 'At 8', name: null },
    ]
    await run(person)
    const titles = memory.requests.flatMap((request) =>
      request.action === 'save' ? [[request.document.content, request.document.title]] : []
    )
    expect(Object.fromEntries(titles)).toEqual({ Tea: longName, 'At 8': undefined })
    expect(await item(person, 'Text')).toMatchObject({ status: 'imported', title: 'At 8' })
  })

  it.each([
    ['answered', run],
    ['never answered', (person: GleanImportPerson) => runAndDie(person, 2)],
  ] as [string, (person: GleanImportPerson) => Promise<unknown>][])(
    'leaves what the person changed or deleted alone, when the first save was %s',
    async (_, first) => {
      const person = await addPerson({ withWorkspace: false })
      glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
      await first(person)
      memory.byText('Tea').by = 'chat:1'
      memory.byText('At 8').isDeleted = true
      await age(11)
      glean.items = [topic('Likes', 'Coffee'), topic('Work', 'At 9')]
      await run(person)

      expect(memory.of(person)).toEqual(['Tea'])
      expect(await item(person, 'Likes')).toMatchObject({
        status: 'imported',
        reason: 'edited_in_sim',
        simObjectId: expect.any(String),
      })
      expect(await item(person, 'Work')).toMatchObject({ status: 'deleted_in_sim' })
      expect(await section(person)).toMatchObject({ imported: 1, deletedInSim: 1, keptSimEdit: 1 })

      const before = memory.requests.length
      glean.items = [topic('Work', 'At 10'), topic('Likes', 'Coffee')]
      await run(person)
      expect(memory.requests).toHaveLength(before)
    }
  )

  it.each([
    [
      'memory is off',
      () => {
        memory.isOff = true
      },
      'memory_off',
    ],
    [
      'the worker is too old',
      () => {
        memory.refuse = () => ({ status: 404, body: {} })
      },
      'memory_off',
    ],
    [
      'it was just erased',
      () => {
        memory.refuse = () => ({ status: 503, body: { code: 'memory_erased' } })
      },
      'memory_erasing',
    ],
    [
      'the worker is down',
      () => {
        memory.refuse = () => ({ status: 502, body: {} })
      },
      'memory_unavailable',
    ],
    [
      'Chat is withheld',
      () => {
        chat.withheld = true
      },
      'chat_off',
    ],
  ] as [string, () => void, string][])(
    'waits while %s, and comes over after',
    async (_, arrange, reason) => {
      const person = await addPerson({ withWorkspace: false })
      glean.items = [topic('Likes', 'Tea')]
      arrange()
      await run(person)
      expect(await item(person, 'Likes')).toMatchObject({ status: 'waiting', reason })
      expect(memory.of(person)).toEqual([])

      memory.isOff = false
      memory.refuse = undefined
      chat.withheld = false
      /** One that surely saved nothing holds nothing back, not even another text. */
      const text = reason === 'memory_unavailable' ? 'Tea' : 'Cocoa'
      glean.items = [topic('Likes', text)]
      await run(person)
      expect(memory.of(person)).toEqual([text])
      expect(await item(person, 'Likes')).toMatchObject({ status: 'imported', reason: null })
    }
  )

  it('gives up on a memory that is refused for good, until it changes', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    memory.refuse = () => ({ status: 400, body: { issues: ['document.title: too_big'] } })
    await run(person)
    expect(await item(person, 'Likes')).toMatchObject({
      status: 'failed',
      reason: 'rejected',
      detail: 'document.title: too_big',
      extraObjects: [],
    })
    await run(person)
    expect(memory.requests).toHaveLength(1)
  })
})

describe('an error in Sim over one memory', () => {
  it('stops neither the others nor the run, for a save and for a removal', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    worker.failures = 1
    expect(await run(person)).toMatchObject({ status: 'completed' })
    expect(memory.of(person)).toEqual(['At 8', 'Tea'])

    glean.items = [topic('Hobby', 'Chess')]
    await age(11)
    await listTwice(person)
    worker.failures = 1
    expect(await run(person)).toMatchObject({ status: 'completed' })
    expect(memory.of(person)).toHaveLength(2)
    await run(person)
    expect(memory.of(person)).toEqual(['Chess'])
  })
})

describe('a listing that is minutes behind', () => {
  it('does not bring in a text without a date over one that has one', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Coffee')]
    await run(person)
    glean.items = [{ ...topic('Likes', 'Tea'), updatedAt: undefined }]
    await run(person)
    expect(memory.of(person)).toEqual(['Coffee'])
    expect(await item(person, 'Likes')).toMatchObject({ versionKey: 'Coffee', pending: false })
  })

  it('does not bring back an older text', async () => {
    const person = await addPerson({ withWorkspace: false })
    const older = { ...topic('Likes', 'Tea'), updatedAt: ago(HOUR_MS) }
    glean.items = [older]
    await run(person)
    glean.items = [topic('Likes', 'Coffee')]
    await run(person)
    glean.items = [older]
    await run(person)
    expect(memory.of(person)).toEqual(['Coffee'])
    expect(await item(person, 'Likes')).toMatchObject({ versionKey: 'Coffee', pending: false })
  })
})

describe('a call that was never answered', () => {
  it('is made again with the newest text, and leaves one memory', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    await runAndDie(person)
    expect(memory.of(person)).toEqual(['Tea'])
    expect(await item(person, 'Likes')).toMatchObject({ status: 'found', simObjectId: null })

    await run(person)
    expect(await item(person, 'Likes')).toMatchObject({ status: 'imported', simRevision: '1' })

    glean.items = [topic('Likes', 'Coffee')]
    await age(11)
    await runAndDie(person)
    glean.items = [topic('Likes', 'Cocoa')]
    await age(11)
    await run(person)
    expect(memory.of(person)).toEqual(['Cocoa'])
    expect(memory.memories.size).toBe(1)
  })

  it('is settled also when the text goes back to what was saved before it', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    await run(person)
    glean.items = [topic('Likes', 'Coffee')]
    await runAndDie(person)
    expect(memory.of(person)).toEqual(['Coffee'])

    glean.items = [topic('Likes', 'Tea')]
    await age(11)
    await run(person)
    expect(memory.of(person)).toEqual(['Tea'])
    expect(await item(person, 'Likes')).toMatchObject({ status: 'imported', extraObjects: [] })
    await run(person)
    expect(calls()).toHaveLength(3)
  })

  it('goes by the text that is sent, which can be newer than what was listed', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    await runAndDie(person)
    const { run: resumed } = await startRun(person, 'manual')
    glean.beforeRead = () => {
      glean.items = [topic('Likes', 'Coffee')]
    }
    await work(resumed.id)
    expect(calls()).toEqual(['save'])

    glean.beforeRead = () => {}
    await age(11)
    await run(person)
    expect(memory.of(person)).toEqual(['Coffee'])
  })

  it('is not undone by a listing from before the text that was sent', async () => {
    const person = await addPerson({ withWorkspace: false })
    const listed = { ...topic('Likes', 'Tea'), updatedAt: ago(HOUR_MS) }
    glean.items = [listed]
    glean.beforeRead = () => {
      glean.items = [topic('Likes', 'Coffee')]
    }
    await run(person)
    expect(memory.of(person)).toEqual(['Coffee'])

    glean.beforeRead = () => {}
    glean.items = [listed]
    await run(person)
    expect(memory.of(person)).toEqual(['Coffee'])
    expect(calls()).toEqual(['save'])
  })

  it('keeps a newer text waiting until the old one can no longer land on top of it', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    await runAndDie(person)
    glean.items = [topic('Likes', 'Coffee')]
    await run(person)
    expect(calls()).toHaveLength(1)
    expect(await item(person, 'Likes')).toMatchObject({ reason: 'memory_unavailable' })

    await age(11)
    await run(person)
    expect(memory.of(person)).toEqual(['Coffee'])
  })

  it('holds back a removal, also once a later save was answered', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person, 'preview')
    await tick(person, 'Work', false)
    await runAndDie(person)
    await run(person)
    expect(await item(person, 'Likes')).toMatchObject({ status: 'imported' })

    glean.items = [topic('Work', 'At 8')]
    await listTwice(person)
    await run(person)
    await age(5)
    await run(person)
    expect(calls()).toEqual(['save', 'save'])
    expect(memory.of(person)).toEqual(['Tea'])

    await age(6)
    await run(person)
    expect(memory.of(person)).toEqual([])
  })

  it('is taken out again if the person unticked the item meanwhile', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    await runAndDie(person)
    await tick(person, 'Likes', false)
    await age(11)
    await run(person)

    expect(memory.of(person)).toEqual([])
    expect(await item(person, 'Likes')).toMatchObject({ status: 'found', simObjectId: null })

    await tick(person, 'Likes', true)
    await run(person)
    expect(memory.of(person)).toEqual(['Tea'])
  })

  it('records a save that was under way as the item was unticked', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    memory.onCall = () => tick(person, 'Likes', false).then(() => {})
    await run(person)

    expect(await item(person, 'Likes')).toMatchObject({ selected: false, status: 'imported' })
    expect(await section(person)).toMatchObject({ imported: 1 })
  })

  it('is not sent once its approval is out of date', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea')]
    const { run: started } = await startRun(person, 'manual')
    const now = Date.now
    let calls = 0
    const clock = vi.spyOn(Date, 'now')
    glean.beforeRead = () => {
      // From here on every look at the clock is ten seconds after the last.
      clock.mockImplementation(() => now() + 10_000 * calls++)
    }
    try {
      await workOnRun(started.id)
    } finally {
      clock.mockRestore()
    }

    expect(calls).toBeGreaterThan(0)
    expect(memory.requests).toEqual([])
  })
})

describe('what Glean no longer has', () => {
  it('is removed, and comes back as a new memory if it returns', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person)
    const { simObjectId } = await item(person, 'Likes')

    glean.items = [topic('Work', 'At 8')]
    await listTwice(person)
    await run(person)
    expect(memory.of(person)).toEqual(['At 8'])
    expect(await item(person, 'Likes')).toMatchObject({
      status: 'skipped',
      reason: 'removed_in_source',
      simObjectId: null,
    })
    expect(await section(person)).toMatchObject({ found: 1, imported: 1, deletedInSim: 0 })
    expect((await importOf(person)).importedCount).toBe(1)

    glean.items.push(topic('Likes', 'Tea'))
    memory.isOff = true
    await run(person)
    expect(await item(person, 'Likes')).toMatchObject({ status: 'waiting', reason: 'memory_off' })
    memory.isOff = false
    await run(person)
    expect(memory.of(person)).toEqual(['At 8', 'Tea'])
    expect((await item(person, 'Likes')).simObjectId).not.toBe(simObjectId)
  })

  it('stays if the person changed it, and stays deleted if they deleted it', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8'), topic('Home', 'Oslo')]
    await run(person)
    memory.byText('Tea').by = 'chat:1'
    memory.byText('At 8').isDeleted = true
    glean.items = [topic('Home', 'Oslo')]
    await listTwice(person)
    await run(person)
    expect(memory.of(person)).toEqual(['Oslo', 'Tea'])
    const before = memory.requests.length
    await run(person)
    expect(memory.requests, 'it is asked about once').toHaveLength(before)

    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8'), topic('Home', 'Oslo')]
    await run(person)
    expect(memory.of(person)).toEqual(['Oslo', 'Tea'])
    expect(await item(person, 'Work')).toMatchObject({ status: 'deleted_in_sim' })
  })

  it('is removed even if its save was never answered', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await runAndDie(person, 2)
    glean.items = [topic('Work', 'At 8')]
    await age(11)
    await listTwice(person)
    await run(person)
    expect(memory.of(person)).toEqual(['At 8'])
  })

  it('gets a new ID when it returns before a removal that found nothing was recorded', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person, 'preview')
    await tick(person, 'Work', false)
    memory.refuse = () => ({ status: 502, body: {} })
    await run(person)
    memory.refuse = undefined
    const [{ recordId }] = memory.requests

    glean.items = [topic('Work', 'At 8')]
    await age(11)
    await listTwice(person)
    await runAndDie(person)
    expect(calls().at(-1)).toBe('remove')

    glean.items = [topic('Work', 'At 8'), topic('Likes', 'Tea')]
    await run(person)
    expect(memory.of(person)).toEqual(['Tea'])
    expect(memory.requests.at(-1)?.recordId).not.toBe(recordId)
  })

  it('is settled first when its removal was not answered, and nothing is saved before', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person)
    glean.items = [topic('Work', 'At 8')]
    await listTwice(person)
    const isDown = () => ({ status: 502, body: {} })
    memory.refuse = isDown
    await run(person)
    expect(calls()).toEqual(['save', 'save', 'remove'])

    glean.items = [topic('Work', 'At 8'), topic('Likes', 'Coffee')]
    memory.onCall = ({ action }) => {
      memory.refuse = action === 'remove' ? isDown : undefined
    }
    await run(person)
    expect(calls().slice(3)).toEqual(['remove'])
    expect(await item(person, 'Likes')).toMatchObject({ reason: 'memory_unavailable' })

    memory.onCall = () => {}
    memory.refuse = undefined
    await run(person)
    expect(memory.of(person)).toEqual(['At 8', 'Coffee'])
    expect(memory.byText('Tea').isDeleted).toBe(true)
  })

  it('is left for later while nothing may be sent for the person', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person)
    glean.items = [topic('Work', 'At 8')]
    await listTwice(person)
    chat.withheld = true
    await run(person)
    expect(calls()).toEqual(['save', 'save'])

    chat.withheld = false
    await run(person)
    expect(memory.of(person)).toEqual(['At 8'])
  })

  it('is not believed to be gone from one listing, which can be minutes behind', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Work', 'At 8'), topic('Likes', 'Tea')]
    await run(person)
    glean.items = [topic('Work', 'At 8')]
    await run(person)
    await ageGone(14)
    await run(person)
    expect(memory.of(person)).toEqual(['At 8', 'Tea'])

    glean.items = [topic('Work', 'At 8'), topic('Likes', 'Tea')]
    await run(person)
    glean.items = [topic('Work', 'At 8')]
    await run(person)
    expect(memory.of(person), 'missing since anew').toEqual(['At 8', 'Tea'])

    await ageGone(15)
    await run(person)
    expect(memory.of(person)).toEqual(['At 8'])
  })

  it('stays if it returns after its removal was refused, also unticked', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Work', 'At 8'), topic('Likes', 'Tea')]
    await run(person)
    await tick(person, 'Likes', false)
    glean.items = [topic('Work', 'At 8')]
    await listTwice(person)
    memory.isOff = true
    await run(person)
    expect(calls().at(-1)).toBe('remove')

    memory.isOff = false
    glean.items = [topic('Work', 'At 8'), topic('Likes', 'Tea')]
    await run(person)
    expect(memory.of(person)).toEqual(['At 8', 'Tea'])
    expect(await item(person, 'Likes')).toMatchObject({ status: 'imported' })
  })

  it('does not hold up the rest of the run while memory does not answer', async () => {
    const person = await addPerson({ withWorkspace: false })
    const many = Array.from({ length: 30 }, (_, at) => topic(`T${at}`, `Text ${at}`))
    glean.items = [topic('Work', 'At 8'), ...many]
    await run(person)
    glean.items = [topic('Work', 'At 8')]
    await listTwice(person)
    const before = memory.requests.length
    memory.refuse = () => ({ status: 503, body: { code: 'memory_unavailable' } })

    expect(await run(person)).toMatchObject({ status: 'completed' })
    expect(memory.requests.length - before).toBe(3)
  })

  it('is not removed on the word of an earlier listing', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person)
    glean.items = [topic('Work', 'At 8')]
    await listTwice(person)
    expect((await item(person, 'Likes')).goneAt).not.toBeNull()

    glean.changeDiscovery = (result) => ({ ...result, coverage: 'since' })
    await run(person)
    await run(person, 'retry')
    expect(memory.of(person)).toEqual(['At 8', 'Tea'])

    glean.changeDiscovery = (result) => result
    glean.items = []
    await run(person)
    expect(memory.of(person), 'an empty listing').toEqual(['At 8', 'Tea'])
  })
})

describe('who it may save for', () => {
  const leave = async ({ organizationId, userId }: GleanImportPerson) => {
    const [{ id: memberId }] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
    const left = await removeUserFromOrganization({ organizationId, userId, memberId })
    expect(left).toMatchObject({ success: true })
  }

  it.each([
    ['they leave', async (person: GleanImportPerson) => void (await leave(person))],
    [
      'imports are turned off',
      async (person: GleanImportPerson) =>
        void (await saveSettings(person.organizationId, person.userId, { enabled: false })),
    ],
    ['Chat is withheld', async () => void (chat.withheld = true)],
    ['an erase is asked for', async (person: GleanImportPerson) => void (await askToErase(person))],
  ])('asks again before every call: once %s, no other is made', async (_, happens) => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = Array.from({ length: 12 }, (_, at) => topic(`T${at}`, `Text ${at}`))
    glean.beforeRead = async () => {
      if (memory.requests.length === 0) return
      glean.beforeRead = () => {}
      await happens(person)
      happened = memory.requests.length
    }
    let happened = -1
    await run(person)
    // Those that were approved just before may still arrive.
    expect(happened).toBeGreaterThan(0)
    expect(memory.requests.length - happened).toBeLessThanOrEqual(2)
  })

  const askToErase = (
    { organizationId, userId }: GleanImportPerson,
    status = 'pending',
    baseUrl = worker.url
  ) =>
    db.insert(outboxEvent).values({
      id: generateId(),
      eventType: MEMORY_CLEANUP_EVENT,
      status,
      payload: {
        request: { version: 1, target: { kind: 'organization_member', organizationId, userId } },
        baseUrl,
        sourceHeaders: {},
      },
    })

  it('is someone who came back only after their erase is done, and they start over', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [topic('Likes', 'Tea'), topic('Work', 'At 8')]
    await run(person)
    memory.byText('At 8').isDeleted = true
    glean.items[1] = topic('Work', 'At 9')
    await run(person)
    await leave(person)
    expect(await itemsOf(person)).toEqual({})

    await db
      .insert(member)
      .values({ id: generateId(), role: 'member', ...person, workspaceId: undefined } as never)
    await db.delete(outboxEvent).where(eq(outboxEvent.eventType, MEMORY_CLEANUP_EVENT))
    await askToErase(person, 'dead_letter')
    const before = memory.requests.length
    await run(person)
    expect(memory.requests).toHaveLength(before)
    expect(await item(person, 'Likes')).toMatchObject({ reason: 'memory_erasing' })

    memory.memories.clear()
    await db
      .update(outboxEvent)
      .set({ status: 'completed' })
      .where(eq(outboxEvent.eventType, MEMORY_CLEANUP_EVENT))
    await run(person)
    expect(memory.of(person)).toEqual(['At 9', 'Tea'])
  })

  it('is not held up by the erase of someone else, or in another environment', async () => {
    const person = await addPerson({ withWorkspace: false })
    const other = { ...person, userId: await addMember(person.organizationId) }
    glean.items = [topic('Likes', 'Tea')]
    await askToErase(other)
    await askToErase({ ...person, organizationId: 'elsewhere' })
    await askToErase(person, 'dead_letter', 'https://other.example.test')
    await run(person)
    expect(memory.of(person)).toEqual(['Tea'])
  })

  it('never mixes two people of one organization', async () => {
    const person = await addPerson({ withWorkspace: false })
    const other = { ...person, userId: await addMember(person.organizationId) }
    glean.items = [topic('Likes', 'Tea')]
    await run(person)
    await run(other)
    expect([memory.of(person), memory.of(other)]).toEqual([['Tea'], ['Tea']])
    expect(memory.memories.size).toBe(2)
  })
})
