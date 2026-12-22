/**
 * A person's import against real PostgreSQL and storage, with only Glean made up: nothing is lost
 * or doubled by a crash, a second worker, the import being turned off or a throttled Glean, and
 * nobody gets what they left out or deleted.
 */
import { db } from '@sim/db'
import {
  folder as fileFolder,
  type ImportSource,
  member,
  sourceImport,
  sourceImportItem,
  sourceImportRun,
  sourceImportSettings,
  user,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const dispatched = vi.hoisted(() => [] as string[])
const withheld = vi.hoisted(() => ({ files: false, search: false }))
const storageChecks = vi.hoisted(() => [] as (string | undefined)[])
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/permission-groups/capability-assertions', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/permission-groups/capability-assertions')>()
  return {
    ...actual,
    isWorkspaceCapabilityWithheld: async (
      ...args: Parameters<typeof actual.isWorkspaceCapabilityWithheld>
    ) => withheld.files || actual.isWorkspaceCapabilityWithheld(...args),
  }
})
vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge/access/availability')>()
  return {
    ...actual,
    isKnowledgeMemberAccessAvailable: async (
      ...args: Parameters<typeof actual.isKnowledgeMemberAccessAvailable>
    ) => !withheld.search && actual.isKnowledgeMemberAccessAvailable(...args),
  }
})
vi.mock('@/lib/billing/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/storage')>()),
  maybeNotifyStorageLimitForBillingContext: async ({ workspaceId }: { workspaceId?: string }) => {
    storageChecks.push(workspaceId)
  },
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))
vi.mock('@/lib/glean/import/dispatch', () => ({
  dispatchRun: async (runId: string) => {
    dispatched.push(runId)
  },
}))

import {
  acquireOrganizationMutationLock,
  removeUserFromOrganization,
} from '@/lib/billing/organizations/membership'
import { GleanUnreadableError } from '@/lib/glean/errors'
import { readAdoption, remindMembers } from '@/lib/glean/import/adoption'
import { IMPORT_SOURCE, ownImport } from '@/lib/glean/import/conditions'
import { GLEAN_IMPORT_NOTICE_EVENT } from '@/lib/glean/import/events'
import { artifactFileWriter } from '@/lib/glean/import/files/artifact-writer'
import {
  addPerson,
  addPersonalWorkspace,
  DAY_MS,
  document,
  expireWaits,
  FakeGlean,
  filesIn,
  importOf,
  itemsOf,
  runRow,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import type { GleanImportRunTrigger } from '@/lib/glean/import/ledger'
import { newListing, readDiscoveryState } from '@/lib/glean/import/progress'
import { readReport } from '@/lib/glean/import/report'
import { workOnRun } from '@/lib/glean/import/run'
import { claimRun, readLatestRun, recordLastCounts, startRun } from '@/lib/glean/import/runs'
import { changeSelection } from '@/lib/glean/import/selection'
import { readSettings, saveSettings } from '@/lib/glean/import/settings'
import { GleanRegistrationError } from '@/lib/glean/import/source'
import { sweepGleanImports } from '@/lib/glean/import/sweep'
import type { GleanImportPerson, GleanItemWriter } from '@/lib/glean/import/writer'
import type { GleanMeetingItem, GleanMeetingPart } from '@/lib/glean/types'
import {
  addMember,
  ago,
  deliver,
  HOUR_MS,
  outboxEvents,
  waitForBlockedQuery,
} from '@/lib/meetings/fixtures.test-helpers'
import { ensureMemberWorkspace } from '@/lib/workspaces/member-workspaces/provision'
import { ConnectorSourceError } from '@/connectors/source-error'

withGleanFixtures()

let glean: FakeGlean
/** What the stand-in for the meeting writer was given, by the record it was given for. */
let meetings: Map<string, GleanMeetingItem[]>

const meetingWriter: GleanItemWriter<'meeting'> = {
  kind: 'meeting',
  async write(_, { ledgerItemId, item, prior }) {
    meetings.set(ledgerItemId, [...(meetings.get(ledgerItemId) ?? []), item])
    return {
      outcome: prior ? 'updated' : 'created',
      object: { type: 'meeting', id: `meeting-${ledgerItemId}`, revision: '1' },
    }
  },
}

beforeEach(async () => {
  // The sweep looks after everyone's, so each test starts with nobody's.
  await db.delete(sourceImport)
  glean = new FakeGlean()
  meetings = new Map()
  dispatched.length = 0
  storageChecks.length = 0
  Object.assign(withheld, { files: false, search: false })
  wiring.source = glean
  wiring.kinds = [importWith(meetingWriter), importWith(artifactFileWriter)]
})

const throttled = () => new ConnectorSourceError('Slow down', 429, 'rate_limit')

/** Works on a run the way its workers would, one after another, however long Glean makes it wait. */
async function finish(runId: string) {
  for (let worker = 0; worker < 20; worker++) {
    await expireWaits(runId)
    if ((await workOnRun(runId)).next === 'nothing') break
  }
  return runRow(runId)
}

async function run(person: GleanImportPerson, trigger: GleanImportRunTrigger, itemIds?: string[]) {
  if (trigger === 'scheduled') {
    await db
      .update(sourceImport)
      .set({ nextRunAt: ago(1) })
      .where(ownImport(person))
  }
  const { run } = await startRun(person, trigger, { itemIds })
  return finish(run.id)
}

/** What a worker that was killed leaves behind, long enough ago for another to take over. */
const abandon = (runId: string) =>
  db
    .update(sourceImportRun)
    .set({ status: 'running', heartbeatAt: ago(HOUR_MS) })
    .where(eq(sourceImportRun.id, runId))

/** A source nobody reads here. The database keeps no list of them. */
const OTHER = 'elsewhere' as ImportSource

async function leave({ organizationId, userId }: GleanImportPerson) {
  const [{ id: memberId }] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
  const left = await removeUserFromOrganization({ organizationId, userId, memberId })
  expect(left).toMatchObject({ success: true })
}

const comeBack = ({ organizationId, userId }: GleanImportPerson) =>
  db.insert(member).values({ id: generateId(), organizationId, userId, role: 'member' })

const named = (files: { name: string }[]) => files.map(({ name }) => name)

describe('a run that is cut short', () => {
  it('goes on from the last page listed and misses nothing', async () => {
    const person = await addPerson()
    glean.pageSize = 2
    glean.items = ['a', 'b', 'c', 'd', 'e'].map((id) => document(id))
    const controller = new AbortController()
    glean.beforeDiscover = (_, { cursor }) => {
      if (cursor === '2') controller.abort()
      controller.signal.throwIfAborted()
    }
    const { run: started } = await startRun(person, 'manual')
    await workOnRun(started.id, { signal: controller.signal })
    expect(Object.keys(await itemsOf(person))).toEqual(['a', 'b'])
    const before = glean.discoveries.filter(({ kind }) => kind === 'artifact').length

    glean.beforeDiscover = () => {}
    const finished = await finish(started.id)

    expect(finished.status).toBe('completed')
    const cursors = glean.discoveries
      .filter(({ kind }) => kind === 'artifact')
      .slice(before)
      .map(({ page }) => page.cursor)
    expect(cursors).toEqual(['2', '4'])
    expect(await filesIn(person.workspaceId)).toHaveLength(5)
  })

  it('resumes an earlier worker’s cursor without relisting the first page', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    const { run: started } = await startRun(person, 'preview')
    const listing = { ...newListing('artifact', new Date()), cursor: '1' }
    await db
      .update(sourceImportRun)
      .set({ progress: { listing, waits: 2, done: ['meeting'] } })
      .where(eq(sourceImportRun.id, started.id))
    expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
    expect(glean.discoveries.map(({ page }) => page.cursor)).toEqual(['1'])
    expect(Object.keys(await itemsOf(person))).toEqual(['b'])
  })

  it('never writes an item twice, whichever side of the write the worker died on', async () => {
    const person = await addPerson()
    glean.items = ['a', 'b', 'c'].map((id) => document(id))
    const { run: started } = await startRun(person, 'manual')
    glean.beforeRead = async ({ externalId }) => {
      if (externalId !== 'b') return
      // Long enough for the items beside it to be written.
      await vi.waitFor(async () => expect(await filesIn(person.workspaceId)).toHaveLength(2), {
        timeout: 10_000,
      })
      await abandon(started.id)
      await workOnRun(started.id, { budgetMs: 0 })
    }
    await workOnRun(started.id)
    expect(await filesIn(person.workspaceId)).toHaveLength(2)

    glean.beforeRead = () => {}
    const finished = await finish(started.id)

    expect(finished.status).toBe('completed')
    expect(named(await filesIn(person.workspaceId))).toEqual([
      'Document a.md',
      'Document b.md',
      'Document c.md',
    ])
    expect(finished.counts).toMatchObject({ artifact: { found: 3, imported: 3 } })
  })

  it('refuses a write from a worker that was replaced while it read from Glean', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const { run: started } = await startRun(person, 'manual')
    glean.beforeRead = async () => {
      await abandon(started.id)
      expect(await claimRun(started.id)).not.toBeNull()
    }

    await workOnRun(started.id)

    expect(await filesIn(person.workspaceId)).toEqual([])
    expect((await itemsOf(person)).a.status).toBe('found')
    expect(glean.closed, 'its session is closed all the same').toBe(glean.opened)
  })

  it('gives up after workers that get nowhere, rather than going round forever', async () => {
    const person = await addPerson()
    const { run: started } = await startRun(person, 'manual')
    glean.beforeOpen = async () => {
      await abandon(started.id)
      await db
        .update(sourceImportRun)
        .set({ lease: sql`${sourceImportRun.lease} + 1` })
        .where(eq(sourceImportRun.id, started.id))
    }
    for (let worker = 0; worker < 6; worker++) await workOnRun(started.id)

    expect(await runRow(started.id)).toMatchObject({ status: 'failed', error: 'stalled' })
  })
})

describe('one run at a time', () => {
  it('answers two starts at once with the same run', async () => {
    const person = await addPerson()

    const starts = await Promise.all([startRun(person, 'manual'), startRun(person, 'manual')])

    expect(new Set(starts.map(({ run }) => run.id)).size).toBe(1)
    expect(starts.filter(({ started }) => started)).toHaveLength(1)
  })

  it.each([
    ['a preview, which would import nothing', 'preview', 'manual'],
    ['a preview, which would try nothing again', 'preview', 'retry'],
    ['a retry, which brings only what it is for', 'retry', 'manual'],
    ['an import, which may be past the items', 'manual', 'retry'],
  ] as const)('refuses what %s', async (_, going, asked) => {
    const person = await addPerson()
    await startRun(person, going)

    await expect(startRun(person, asked)).rejects.toMatchObject({ code: 'conflict' })
  })

  it('answers a look at Glean with any run that lists it, which a retry does not', async () => {
    const [importing, retrying] = [await addPerson(), await addPerson()]
    const { run: going } = await startRun(importing, 'manual')
    await startRun(retrying, 'retry')

    expect(await startRun(importing, 'preview')).toMatchObject({
      run: { id: going.id },
      started: false,
    })
    await expect(startRun(retrying, 'preview')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('lets a live worker be, so a second dispatch does nothing', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const { run: started } = await startRun(person, 'manual')
    let second: Awaited<ReturnType<typeof workOnRun>> | undefined
    glean.beforeRead = async () => {
      second = await workOnRun(started.id)
    }

    await workOnRun(started.id)

    expect(second).toEqual({ next: 'nothing' })
    expect(await runRow(started.id)).toMatchObject({ status: 'completed', lease: 1 })
  })
})

describe('what a person left out', () => {
  it('never comes over, even when it changes, while what is new does', async () => {
    const person = await addPerson()
    glean.items = [document('kept'), document('left')]
    await run(person, 'preview')
    const { left } = await itemsOf(person)
    await changeSelection(person, { items: [{ id: left.id, selected: false }] })
    await run(person, 'manual')

    glean.items = [
      document('kept'),
      document('left', { body: 'Changed in Glean' }),
      document('new'),
    ]
    await run(person, 'scheduled')

    expect(named(await filesIn(person.workspaceId))).toEqual([
      'Document kept.md',
      'Document new.md',
    ])
  })

  it('stays out when a whole section was unticked, and so does what is new there', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'preview')
    await changeSelection(person, { sections: [{ section: 'artifact', mode: 'only_selected' }] })

    glean.items.push(document('b'))
    await run(person, 'manual')

    expect(await filesIn(person.workspaceId)).toEqual([])
  })

  it('is not written when it is unticked while Glean is being read', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'preview')
    const { a } = await itemsOf(person)
    glean.beforeRead = async () => {
      await changeSelection(person, { items: [{ id: a.id, selected: false }] })
    }

    const finished = await run(person, 'manual')

    expect(finished.status).toBe('completed')
    expect(await filesIn(person.workspaceId)).toEqual([])
  })

  it('does not include what someone else owns and the person can only open', async () => {
    const person = await addPerson()
    const notes = { externalId: 'm', versionKey: '1', markdown: 'Notes' }
    glean.items = [
      {
        kind: 'meeting',
        externalId: 'm',
        versionKey: '1',
        title: 'Theirs',
        ownedByCaller: false,
        attendees: [],
        parts: { notes },
      },
    ]
    await run(person, 'preview')
    await changeSelection(person, {
      sections: [{ section: 'meeting', mode: 'all_except_excluded' }],
    })
    await run(person, 'manual')

    expect((await itemsOf(person)).m).toMatchObject({ selected: false, status: 'found' })
  })

  it('starts documents other people own unticked, and copies one that is ticked', async () => {
    const person = await addPerson()
    const owner = { name: 'Ada Example' }
    glean.items = [
      document('mine'),
      document('theirs', { ownedByCaller: false, owner }),
      document('unwanted', { ownedByCaller: false, owner }),
    ]
    await run(person, 'preview')
    const { theirs } = await itemsOf(person)
    await changeSelection(person, { items: [{ id: theirs.id, selected: true }] })

    await run(person, 'manual')

    const files = await filesIn(person.workspaceId)
    expect(files.map(({ name, folder }) => [name, folder])).toEqual([
      ['Document mine.md', 'From Glean'],
      ['Document theirs.md', 'Shared with you'],
    ])
    expect(files[1].text).toContain('Ada Example')
  })

  it('links the report to the “From Glean” folder when only a subfolder was filled', async () => {
    const person = await addPerson()
    const owner = { name: 'Ada Example' }
    glean.items = [document('theirs', { ownedByCaller: false, owner })]
    await run(person, 'preview')
    const { theirs } = await itemsOf(person)
    await changeSelection(person, { items: [{ id: theirs.id, selected: true }] })

    await run(person, 'manual')

    const { folder } = await readReport(person)
    const [landing] = folder
      ? await db
          .select({ name: fileFolder.name, workspaceId: fileFolder.workspaceId })
          .from(fileFolder)
          .where(eq(fileFolder.id, folder.id))
      : []
    expect(landing).toEqual({ name: 'From Glean', workspaceId: person.workspaceId })
    expect(folder?.workspaceId).toBe(person.workspaceId)
  })

  it('links no folder while nothing has landed in it', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    glean.unreadable.add('a')

    await run(person, 'manual')

    const [{ destinations }] = await db
      .select({ destinations: sourceImport.destinations })
      .from(sourceImport)
      .where(eq(sourceImport.userId, person.userId))
    expect(destinations.root, 'the folder was made before the item failed').toBeDefined()
    expect((await readReport(person)).folder).toBeNull()

    glean.items = [document('a'), document('b')]
    await run(person, 'manual')
    expect((await readReport(person)).folder?.id).toBe(destinations.root)
  })
})

describe('what Glean no longer lists', () => {
  it('is marked only once everything was listed', async () => {
    const person = await addPerson()
    glean.pageSize = 1
    glean.items = [document('a'), document('b'), document('c')]
    await run(person, 'manual')
    glean.remove('c')

    glean.beforeDiscover = (_, { cursor }) => {
      if (cursor) throw throttled()
    }
    const failed = await run(person, 'manual')
    expect(failed).toMatchObject({ status: 'failed', error: 'glean_unavailable' })
    expect((await itemsOf(person)).c.goneAt).toBeNull()

    glean.beforeDiscover = () => {}
    await run(person, 'manual')
    expect((await itemsOf(person)).c).toMatchObject({
      status: 'imported',
      goneAt: expect.any(Date),
    })
    expect(await filesIn(person.workspaceId)).toHaveLength(3)

    glean.items.push(document('c'))
    await run(person, 'manual')
    expect((await itemsOf(person)).c.goneAt).toBeNull()
  })

  it('is not taken from a listing that moved up past an item between two pages', async () => {
    const person = await addPerson()
    glean.pageSize = 2
    glean.items = ['a', 'b', 'c', 'd', 'e'].map((id) => document(id))
    await run(person, 'manual')
    glean.remove('e')
    glean.beforeDiscover = (_, { cursor }) => {
      if (cursor) glean.remove('a')
    }

    expect((await run(person, 'manual')).status).toBe('completed')
    const items = await itemsOf(person)
    expect(items.e.goneAt).toBeInstanceOf(Date)
    expect(items.c.goneAt, 'never listed, and still there').toBeNull()
  })

  it.each([
    ['Glean will not open it', () => glean.unreadable.add('b')],
    [
      'Glean does not answer',
      () => {
        glean.beforeRead = ({ externalId }) => {
          if (externalId === 'b') throw throttled()
        }
      },
    ],
  ])('is not taken from a listing without it while %s', async (_, obstruct) => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    await run(person, 'manual')
    glean.remove('b')
    obstruct()
    expect((await run(person, 'manual')).status).toBe('completed')
    expect((await itemsOf(person)).b.goneAt).toBeNull()

    glean.unreadable.clear()
    glean.beforeRead = () => {}
    await run(person, 'manual')
    expect((await itemsOf(person)).b.goneAt).toBeInstanceOf(Date)
  })

  it('is asked about again soon when Glean did not answer, without holding up the import', async () => {
    const person = await addPerson()
    const lost = Array.from({ length: 5 }, (_, n) => `lost-${n}`)
    glean.items = [document('a'), document('deleted'), ...lost.map((id) => document(id))]
    await run(person, 'manual')
    const state = readDiscoveryState((await importOf(person)).discoveryState)
    if (!state.artifact) throw new Error('Documents were not listed')
    const artifact = { ...state.artifact, fullyListedAt: ago(8 * DAY_MS).toISOString() }
    await db
      .update(sourceImport)
      .set({ discoveryState: { ...state, artifact } })
      .where(ownImport(person))
    glean.items = [document('a'), document('new')]
    glean.beforeRead = ({ externalId }) => {
      if (externalId.startsWith('lost')) throw throttled()
    }

    const { run: started } = await startRun(person, 'manual')
    expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
    expect(named(await filesIn(person.workspaceId))).toContain('Document new.md')
    expect((await itemsOf(person)).deleted.goneAt).toBeInstanceOf(Date)

    glean.beforeRead = () => {}
    glean.discoveries = []
    await run(person, 'scheduled')
    expect(glean.discoveries.filter(({ page }) => page.since)).toEqual([
      expect.objectContaining({ kind: 'meeting' }),
    ])
    expect((await itemsOf(person))['lost-0'].goneAt).toBeInstanceOf(Date)
  })

  it('is not asked about further once Glean answers for none of them', async () => {
    const person = await addPerson()
    glean.items = Array.from({ length: 31 }, (_, n) => document(`old-${n}`))
    await run(person, 'preview')
    glean.items = [document('old-0')]
    glean.reads = []
    glean.beforeRead = () => {
      throw throttled()
    }

    expect((await run(person, 'preview')).status).toBe('completed')
    expect(glean.reads).toHaveLength(12)
  })

  it('is asked about item by item, going on where an earlier worker stopped', async () => {
    const person = await addPerson()
    const ids = Array.from({ length: 30 }, (_, n) => `old-${n}`)
    glean.items = [document('a'), ...ids.map((id) => document(id))]
    await run(person, 'preview')
    glean.items = [document('a')]
    glean.reads = []
    const worker = new AbortController()
    glean.beforeRead = () => {
      if (glean.reads.length === 14) worker.abort()
      worker.signal.throwIfAborted()
    }

    const { run: started } = await startRun(person, 'preview')
    expect(await workOnRun(started.id, { signal: worker.signal })).toMatchObject({
      next: 'continue',
    })
    const settled = Object.values(await itemsOf(person))
      .filter(({ goneAt }) => goneAt !== null)
      .map(({ externalId }) => externalId)
    expect(settled).toHaveLength(12)
    glean.reads = []
    glean.beforeRead = () => {}

    expect((await finish(started.id)).status).toBe('completed')
    expect(glean.reads.sort()).toEqual(ids.filter((id) => !settled.includes(id)).sort())
    const items = await itemsOf(person)
    expect(Object.keys(items).filter((id) => items[id].goneAt === null)).toEqual(['a'])
  })

  it('is not taken from a scheduled run, which asks only for what changed', async () => {
    const person = await addPerson()
    const old = ago(10 * DAY_MS)
    glean.items = [
      document('old', { updatedAt: old }),
      document('fresh', { updatedAt: new Date() }),
    ]
    await run(person, 'manual')

    await run(person, 'scheduled')

    expect(glean.discoveries.at(-1)?.page.since).toBeInstanceOf(Date)
    expect((await itemsOf(person)).old.goneAt).toBeNull()
  })

  it('is not taken from a listing cut short with no place to go on from, which the run owns up to', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    await run(person, 'manual')
    glean.remove('b')
    glean.changeDiscovery = (result) => ({ ...result, hasMore: true, nextCursor: undefined })

    const finished = await run(person, 'manual')

    expect(finished).toMatchObject({ status: 'failed', error: 'glean_unavailable' })
    expect((await itemsOf(person)).b.goneAt).toBeNull()
  })

  it('is judged afresh when a forgotten cursor makes the listing start over', async () => {
    const person = await addPerson()
    glean.pageSize = 1
    glean.items = [document('a'), document('b')]
    await run(person, 'manual')
    let refused = false
    glean.beforeDiscover = (kind, { cursor }) => {
      if (kind !== 'artifact' || !cursor || refused) return
      refused = true
      glean.remove('a')
      throw new ConnectorSourceError('Unknown cursor', 400, 'request_rejected')
    }

    const finished = await run(person, 'manual')

    expect(finished.status).toBe('completed')
    expect((await itemsOf(person)).a.goneAt).toBeInstanceOf(Date)
  })
})

describe('a listing that cannot be finished', () => {
  it('starts over only once a change of selection is through, whose items are the same', async () => {
    const person = await addPerson()
    glean.pageSize = 1
    glean.items = [document('a'), document('b')]
    const { run: started } = await startRun(person, 'manual')
    const [locked, commit] = [createDeferred<void>(), createDeferred<void>()]
    let choosing: Promise<void> | undefined
    glean.beforeDiscover = async (kind, { cursor }) => {
      if (kind !== 'artifact' || !cursor || choosing) return
      choosing = db.transaction(async (tx) => {
        await tx.select().from(sourceImport).where(ownImport(person)).for('update')
        locked.resolve()
        await commit.promise
      })
      await locked.promise
      throw new ConnectorSourceError('Unknown cursor', 400, 'request_rejected')
    }
    const working = finish(started.id)
    try {
      await waitForBlockedQuery()
      expect((await itemsOf(person)).a.lastSeenRunId).toBe(started.id)
    } finally {
      commit.resolve()
      await choosing
    }

    expect((await working).status).toBe('completed')
  })

  it('starts over when its place in it no longer works after a wait', async () => {
    const person = await addPerson()
    glean.pageSize = 1
    glean.items = [document('a'), document('b')]
    let begun = 0
    glean.beforeDiscover = (kind, { cursor }) => {
      if (kind !== 'artifact') return
      if (!cursor) begun++
      else if (begun < 2) {
        throw new ConnectorSourceError('The page is empty', 502, 'provider_unavailable')
      }
    }

    expect(await run(person, 'manual')).toMatchObject({ status: 'completed', error: null })
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md', 'Document b.md'])
  })

  it('is not waited on when Glean’s answer cannot be read, and the rest comes over', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    glean.beforeDiscover = (kind) => {
      if (kind === 'meeting') throw new GleanUnreadableError('unexpected_shape', 'search: the date')
    }
    const { run: started } = await startRun(person, 'manual')

    expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
    expect(await runRow(started.id)).toMatchObject({ status: 'failed', error: 'glean_unavailable' })
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
  })

  it('is given up when Glean keeps refusing its own cursor, and what it found comes over', async () => {
    const person = await addPerson()
    glean.pageSize = 1
    glean.items = [document('a'), document('b')]
    glean.beforeDiscover = (_, { cursor }) => {
      if (cursor) throw new ConnectorSourceError('Unknown cursor', 400, 'request_rejected')
    }

    const finished = await run(person, 'manual')

    expect(finished).toMatchObject({ status: 'failed', error: 'glean_unavailable' })
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
  })

  it('has room for new shared documents once old ones are gone from Glean', async () => {
    const person = await addPerson()
    await run(person, 'preview')
    const { id: importId } = await importOf(person)
    await db.insert(sourceImportItem).values(
      Array.from({ length: 5_000 }, (_, n) => ({
        id: generateId(),
        importId,
        kind: 'artifact' as const,
        section: 'shared_artifact' as const,
        externalId: `old-${n}`,
        versionKey: 'v1',
        title: 'Old',
        ownedByCaller: false,
        selected: false,
        goneAt: ago(DAY_MS),
        sortAt: ago(DAY_MS),
      }))
    )
    glean.items = [document('new', { ownedByCaller: false })]

    await run(person, 'preview')

    expect(Object.keys(await itemsOf(person))).toContain('new')
  })

  it('goes on past any number of pages with nothing on them that can be imported', async () => {
    const person = await addPerson()
    glean.pageSize = 1
    glean.items = [...Array.from({ length: 60 }, (_, n) => document(`bare-${n}`)), document('last')]
    glean.changeDiscovery = (result) => {
      const refs = result.refs.filter(({ externalId }) => externalId === 'last')
      return { ...result, refs, notImportable: result.refs.length - refs.length }
    }

    expect((await run(person, 'preview')).status).toBe('completed')
    expect(Object.keys(await itemsOf(person))).toEqual(['last'])
  })

  it('is given up when it goes round in a circle', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    let page = 0
    glean.changeDiscovery = (result) => ({
      ...result,
      hasMore: true,
      nextCursor: page++ % 2 ? '0' : '00',
    })

    expect(await run(person, 'preview')).toMatchObject({
      status: 'failed',
      error: 'glean_unavailable',
    })
  })
})

describe('a meeting whose parts Glean lists apart', () => {
  const part = (externalId: string, versionKey = 'v1'): GleanMeetingPart => ({
    externalId,
    versionKey,
    markdown: externalId,
  })
  const meeting = (parts: GleanMeetingItem['parts']): GleanMeetingItem => ({
    kind: 'meeting',
    externalId: (parts.summary ?? parts.notes)?.externalId ?? '',
    versionKey: JSON.stringify(parts),
    title: 'Standup',
    ownedByCaller: true,
    attendees: [],
    parts,
  })

  it('lists meetings in a preview after an earlier listing fails, without making it wait', async () => {
    const person = await addPerson()
    wiring.kinds.reverse()
    glean.items = [meeting({ notes: part('notes') })]
    glean.beforeDiscover = (kind) => {
      if (kind === 'artifact') throw new ConnectorSourceError('Down', 503, 'provider_unavailable')
    }
    const { run: started } = await startRun(person, 'preview')
    expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
    expect(await runRow(started.id)).toMatchObject({
      status: 'failed',
      progress: { unlisted: ['artifact'] },
      counts: { meeting: { found: 1 } },
    })
  })

  it('brings meetings in an import while an earlier listing that failed waits', async () => {
    const person = await addPerson()
    wiring.kinds.reverse()
    glean.items = [document('a'), meeting({ notes: part('notes') })]
    let down = true
    glean.beforeDiscover = (kind) => {
      if (down && kind === 'artifact') {
        throw new ConnectorSourceError('Down', 503, 'provider_unavailable')
      }
    }
    const { run: started } = await startRun(person, 'manual')
    expect(await workOnRun(started.id)).toMatchObject({
      next: 'continue',
      resumeAt: expect.any(Date),
    })
    expect(meetings.size).toBe(1)
    expect((await runRow(started.id)).progress).toMatchObject({ jobs: { artifact: { waits: 1 } } })

    down = false
    expect(await finish(started.id)).toMatchObject({ status: 'completed', error: null })
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
  })

  it('leaves a run to the next worker when Sim fails, rather than blame Glean', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const artifacts = importWith(artifactFileWriter)
    wiring.kinds = [importWith(meetingWriter), artifacts]
    const failing = vi
      .spyOn(artifacts, 'isAvailable')
      .mockRejectedValueOnce(new Error('Connection terminated'))
    try {
      const { run: started } = await startRun(person, 'manual')
      expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
      expect(await runRow(started.id)).toMatchObject({ status: 'running', error: null })
      await abandon(started.id)
      expect(await finish(started.id)).toMatchObject({ status: 'completed', error: null })
      expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
    } finally {
      failing.mockRestore()
    }
  })

  it('saves another kind before a scheduled retry and resumes only the interrupted page', async () => {
    const person = await addPerson()
    await run(person, 'manual')
    await db
      .update(sourceImport)
      .set({ nextRunAt: ago(1) })
      .where(ownImport(person))
    glean.pageSize = 1
    glean.items = [
      meeting({ notes: part('one') }),
      meeting({ notes: part('two') }),
      document('good'),
    ]
    glean.beforeDiscover = (kind, { cursor }) => {
      if (kind === 'meeting' && cursor)
        throw new ConnectorSourceError('Down', 503, 'provider_unavailable')
    }
    const { run: started } = await startRun(person, 'scheduled')
    expect(await workOnRun(started.id)).toMatchObject({
      next: 'continue',
      resumeAt: expect.any(Date),
    })
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document good.md'])
    glean.discoveries = []
    glean.beforeDiscover = () => {}
    expect(await finish(started.id)).toMatchObject({ status: 'completed' })
    expect(glean.discoveries).toEqual([
      expect.objectContaining({ kind: 'meeting', page: expect.objectContaining({ cursor: '1' }) }),
    ])
    expect(meetings.size).toBe(2)
  })

  it('keeps separate retry budgets when both listings fail and one recovers first', async () => {
    const person = await addPerson()
    await run(person, 'manual')
    await db
      .update(sourceImport)
      .set({ nextRunAt: ago(1) })
      .where(ownImport(person))
    glean.items = [document('a'), meeting({ notes: part('notes') })]
    let recovered = false
    glean.beforeDiscover = (kind) => {
      if (!recovered || kind === 'meeting')
        throw new ConnectorSourceError('Down', 503, 'provider_unavailable')
    }
    const { run: started } = await startRun(person, 'scheduled')
    await workOnRun(started.id)
    expect((await runRow(started.id)).progress).toMatchObject({
      jobs: { meeting: { waits: 1 }, artifact: { waits: 1 } },
    })
    recovered = true
    await expireWaits(started.id)
    await workOnRun(started.id)
    expect((await runRow(started.id)).progress).toMatchObject({
      jobs: { meeting: { waits: 2 } },
      done: ['artifact'],
    })
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
    glean.beforeDiscover = () => {}
    glean.discoveries = []
    expect((await finish(started.id)).status).toBe('completed')
    expect(glean.discoveries.map(({ kind }) => kind)).toEqual(['meeting'])
  })

  it('lets another kind finish before retrying an unfinished write', async () => {
    const person = await addPerson()
    wiring.kinds.reverse()
    glean.items = [document('a'), meeting({ notes: part('notes') })]
    const broken = vi.spyOn(artifactFileWriter, 'write').mockRejectedValueOnce(new Error('Down'))
    try {
      const { run: started } = await startRun(person, 'manual')
      expect(await workOnRun(started.id)).toMatchObject({
        next: 'continue',
        resumeAt: expect.any(Date),
      })
      expect(meetings.size).toBe(1)
      expect((await itemsOf(person)).a.status).toBe('found')
      expect(await finish(started.id)).toMatchObject({ status: 'completed' })
      expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
      expect([...meetings.values()].flat()).toHaveLength(1)
    } finally {
      broken.mockRestore()
    }
  })

  it('stops the queued items as soon as one loses authorization', async () => {
    const person = await addPerson()
    glean.items = Array.from({ length: 6 }, (_, i) => [
      document(String(i)),
      meeting({ notes: part(`notes-${i}`) }),
    ]).flat()
    const started = createDeferred<void>()
    glean.beforeRead = async () => {
      if (glean.reads.length === 3) started.resolve()
      await started.promise
      throw new ConnectorSourceError('Signed out', 401, 'authorization')
    }
    expect(await run(person, 'manual')).toMatchObject({ status: 'failed', error: 'needs_reauth' })
    expect(glean.reads).toHaveLength(3)
    expect(meetings.size).toBe(0)
    expect(await filesIn(person.workspaceId)).toHaveLength(0)
  })

  it('does not advance other kinds while Glean is throttling the run', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    glean.beforeDiscover = (kind) => {
      if (kind === 'meeting') throw throttled()
    }
    const { run: started } = await startRun(person, 'manual')
    expect(await workOnRun(started.id)).toMatchObject({
      next: 'continue',
      resumeAt: expect.any(Date),
    })
    expect(await filesIn(person.workspaceId)).toHaveLength(0)
    glean.beforeDiscover = () => {}
    await finish(started.id)
    expect(await filesIn(person.workspaceId)).toHaveLength(1)
  })

  it('stays one meeting when its summary appears after its notes', async () => {
    const person = await addPerson()
    glean.items = [meeting({ notes: part('notes') })]
    await run(person, 'manual')

    glean.items = [meeting({ summary: part('summary'), notes: part('notes') })]
    glean.beforeRead = (ref) => {
      // The record keeps the ID it was first seen under, and Glean now lists it by the other.
      if (ref.kind === 'meeting') glean.items[0].externalId = ref.externalId
    }
    await run(person, 'manual')

    const items = await itemsOf(person)
    expect(Object.keys(items)).toEqual(['notes'])
    expect(items.notes).toMatchObject({ summaryExternalId: 'summary', notesExternalId: 'notes' })
    expect(meetings.get(items.notes.id)).toHaveLength(2)
  })

  it('stays one meeting, and is not read again, when the parts come on different pages', async () => {
    const person = await addPerson()
    glean.items = [meeting({ summary: part('summary'), notes: part('notes') })]
    await run(person, 'manual')
    glean.reads = []

    glean.pageSize = 1
    glean.items = [meeting({ notes: part('notes') }), meeting({ summary: part('summary') })]
    await run(person, 'manual')

    expect(Object.keys(await itemsOf(person))).toEqual(['summary'])
    expect(glean.reads).toEqual([])
  })

  it('stays two meetings when both were imported apart and Glean then joins them', async () => {
    const person = await addPerson()
    glean.items = [meeting({ summary: part('summary') }), meeting({ notes: part('notes') })]
    await run(person, 'manual')

    glean.items = [meeting({ summary: part('summary', 'v2'), notes: part('notes') })]
    await run(person, 'manual')

    const items = await itemsOf(person)
    expect(items.summary).toMatchObject({ summaryExternalId: 'summary', notesExternalId: null })
    expect(items.notes).toMatchObject({ summaryExternalId: null, notesExternalId: 'notes' })
    expect(meetings.get(items.summary.id)).toHaveLength(2)
    expect(meetings.get(items.notes.id)).toHaveLength(1)
  })
})

describe('when Glean will not answer', () => {
  it('leaves a throttled item to the next run, and brings the others', async () => {
    const person = await addPerson()
    glean.items = ['a', 'b', 'c', 'd'].map((id) => document(id))
    glean.beforeRead = ({ externalId }) => {
      if (externalId === 'b') throw throttled()
    }

    const finished = await run(person, 'manual')
    expect(finished).toMatchObject({
      status: 'completed',
      counts: { artifact: { imported: 3, waiting: 1, failed: 0 } },
    })
    expect((await itemsOf(person)).b).toMatchObject({ status: 'waiting', reason: 'rate_limited' })

    glean.beforeRead = () => {}
    await run(person, 'scheduled')
    expect((await itemsOf(person)).b.status).toBe('imported')
  })

  it('stops for a while and goes on, instead of putting a whole library off to tomorrow', async () => {
    const person = await addPerson()
    glean.items = Array.from({ length: 40 }, (_, index) => document(`item-${index}`))
    let calls = 0
    glean.beforeRead = () => {
      if (++calls <= 12) throw throttled()
    }
    const { run: started } = await startRun(person, 'manual')

    const first = await workOnRun(started.id)
    expect(first).toMatchObject({ next: 'continue', resumeAt: expect.any(Date) })
    expect(await workOnRun(started.id), 'too soon').toEqual({ next: 'nothing' })

    const finished = await finish(started.id)
    expect(finished.counts).toMatchObject({ artifact: { imported: 28, waiting: 12 } })
  })

  it('ends with everything else waiting when Glean stays down', async () => {
    const person = await addPerson()
    glean.items = Array.from({ length: 80 }, (_, index) => document(`item-${index}`))
    glean.beforeRead = () => {
      throw new ConnectorSourceError('Down', 503, 'provider_unavailable')
    }

    const finished = await run(person, 'manual')

    expect(finished).toMatchObject({
      status: 'completed',
      counts: { artifact: { imported: 0, waiting: 80, failed: 0 } },
    })
    expect(glean.reads.length).toBeLessThan(80)
  })

  it('goes on past an item Sim cannot save, and says so in the end', async () => {
    const person = await addPerson()
    glean.items = [document('good'), document('bad')]
    const { write } = artifactFileWriter
    const broken = vi.spyOn(artifactFileWriter, 'write').mockImplementation(async (tx, input) => {
      if (input.item.externalId === 'bad') throw new Error('secret parameter values')
      return write(tx, input)
    })
    try {
      const { run: started } = await startRun(person, 'manual')
      const first = await workOnRun(started.id)
      expect(first, 'an outage of Sim’s own is given time to pass').toMatchObject({
        resumeAt: expect.any(Date),
      })
      const finished = await finish(started.id)

      expect(finished.status).toBe('completed')
      const { good, bad } = await itemsOf(person)
      expect(good.status).toBe('imported')
      expect(bad).toMatchObject({ status: 'failed', reason: 'rejected' })
      expect(bad.detail).not.toContain('secret')
    } finally {
      broken.mockRestore()
    }
  })
})

describe('a worker told to stop while it asks Glean', () => {
  const worker = () => {
    const controller = new AbortController()
    return {
      signal: controller.signal,
      stop: () => {
        controller.abort()
        controller.signal.throwIfAborted()
      },
    }
  }

  it('leaves the items it was on to the next worker, not to the next run', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const { run: started } = await startRun(person, 'manual')
    const { signal, stop } = worker()
    glean.beforeRead = stop

    expect(await workOnRun(started.id, { signal })).toMatchObject({ next: 'continue' })
    expect((await itemsOf(person)).a).toMatchObject({ status: 'found', settledRunId: null })

    glean.beforeRead = () => {}
    await finish(started.id)
    expect((await itemsOf(person)).a.status).toBe('imported')
  })

  it('does not give a listing up for it, however long the run has waited', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const { run: started } = await startRun(person, 'manual')
    await db
      .update(sourceImportRun)
      .set({ progress: { waits: 4 } })
      .where(eq(sourceImportRun.id, started.id))
    const { signal, stop } = worker()
    glean.beforeDiscover = stop

    expect(await workOnRun(started.id, { signal })).toMatchObject({ next: 'continue' })

    glean.beforeDiscover = () => {}
    expect(await finish(started.id)).toMatchObject({ status: 'completed', error: null })
  })
})

describe('trying failed items again', () => {
  async function withFailures(person: GleanImportPerson) {
    glean.items = ['one', 'two', 'slow'].map((id) => document(id))
    glean.beforeRead = ({ externalId }) => {
      if (externalId === 'slow') throw throttled()
    }
    const refuse = vi.spyOn(artifactFileWriter, 'write').mockResolvedValue({
      outcome: 'failed',
      reason: 'rejected',
      detail: 'No',
    })
    await run(person, 'manual')
    refuse.mockRestore()
    glean.beforeRead = () => {}
    glean.reads = []
  }

  it('brings all of them, though Glean has not changed, and nothing else that is due', async () => {
    const person = await addPerson()
    await withFailures(person)

    await run(person, 'retry')

    expect(glean.reads.sort()).toEqual(['one', 'two'])
    const { one, two, slow } = await itemsOf(person)
    expect([one.status, two.status, slow.status]).toEqual(['imported', 'imported', 'waiting'])
  })

  it('does not put off the scheduled import, since it lists nothing new', async () => {
    const person = await addPerson()
    await withFailures(person)
    const nextRunAt = new Date(Date.now() + 5 * 60_000)
    await db.update(sourceImport).set({ nextRunAt }).where(ownImport(person))

    await run(person, 'retry')

    expect((await importOf(person)).nextRunAt).toEqual(nextRunAt)
  })

  it('leaves out what is too large, unless it is named', async () => {
    const person = await addPerson()
    await withFailures(person)
    const { one } = await itemsOf(person)
    await db
      .update(sourceImportItem)
      .set({ reason: 'too_large' })
      .where(eq(sourceImportItem.id, one.id))

    await run(person, 'retry')
    expect(glean.reads).toEqual(['two'])

    await run(person, 'retry', [one.id])
    expect(glean.reads).toEqual(['two', 'one'])
  })

  it('is the only thing that brings them while Glean has not changed', async () => {
    const person = await addPerson()
    await withFailures(person)

    await run(person, 'scheduled')

    expect(glean.reads).toEqual(['slow'])
  })

  it('brings only the one that was named, also after being cut short', async () => {
    const person = await addPerson()
    await withFailures(person)
    // Due again by itself, since Glean changed it.
    glean.items = [document('one'), document('two', { body: 'Changed' }), document('slow')]
    await run(person, 'preview')
    const { one, two: changed } = await itemsOf(person)
    expect(changed.pending).toBe(true)

    const { run: retry } = await startRun(person, 'retry', { itemIds: [one.id] })
    await workOnRun(retry.id, { budgetMs: 0 })
    await finish(retry.id)

    expect(glean.reads).toEqual(['one'])
  })
})

describe('turning the import off', () => {
  it('stops writes at once, and turning it on ends where an undisturbed run would', async () => {
    const person = await addPerson()
    const admin = await addMember(person.organizationId, 'owner')
    glean.items = Array.from({ length: 5 }, (_, index) => document(`item-${index}`))
    const { run: started } = await startRun(person, 'manual')
    let written = -1
    let off = false
    glean.beforeRead = async () => {
      if (off) return
      off = true
      await saveSettings(person.organizationId, admin, { enabled: false })
      written = (await filesIn(person.workspaceId)).length
    }

    await workOnRun(started.id)
    expect((await runRow(started.id)).status).toBe('paused')
    expect(await filesIn(person.workspaceId)).toHaveLength(written)
    expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
    await expect(startRun(person, 'manual')).rejects.toMatchObject({ code: 'conflict' })

    await saveSettings(person.organizationId, admin, { enabled: true })
    await sweepGleanImports(new Date(Date.now() + 5 * 60_000))
    expect(dispatched).toContain(started.id)
    expect(await finish(started.id)).toMatchObject({ status: 'completed' })
    expect(await filesIn(person.workspaceId)).toHaveLength(5)
  })

  it('happens by itself when Glean rejects the registration, and tells the admins once', async () => {
    const person = await addPerson()
    const admin = await addMember(person.organizationId, 'owner')
    const colleague = { ...person, userId: await addMember(person.organizationId) }
    glean.items = [document('a')]
    const { run: mine } = await startRun(person, 'manual')
    const { run: theirs } = await startRun(colleague, 'manual')
    glean.beforeOpen = () => {
      throw new GleanRegistrationError()
    }

    await Promise.all([workOnRun(mine.id), workOnRun(theirs.id)])

    expect([(await runRow(mine.id)).status, (await runRow(theirs.id)).status]).toEqual([
      'paused',
      'paused',
    ])
    expect((await importOf(person)).signInLostAt).toBeNull()
    const notices = await outboxEvents(
      GLEAN_IMPORT_NOTICE_EVENT,
      'organizationId',
      person.organizationId
    )
    expect(notices.map(({ payload }) => payload)).toEqual([
      { kind: 'registration_rejected', organizationId: person.organizationId, userId: admin },
    ])

    glean.beforeOpen = () => {}
    await saveSettings(person.organizationId, admin, { enabled: true })
    expect((await finish(mine.id)).status).toBe('completed')
  })

  it('is not done by a worker that was replaced before Glean turned it down', async () => {
    const person = await addPerson()
    const { run: started } = await startRun(person, 'manual')
    glean.beforeOpen = async () => {
      await abandon(started.id)
      await claimRun(started.id)
      throw new GleanRegistrationError()
    }

    await workOnRun(started.id)

    expect((await runRow(started.id)).status).toBe('running')
    await expect(startRun(person, 'manual')).resolves.toMatchObject({ started: false })
  })

  it('leaves what came over readable, and lets a person stop for good', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    await run(person, 'manual')
    const before = await readReport(person)
    glean.items.push(document('c'))
    const { run: parked } = await startRun(person, 'manual')
    await saveSettings(person.organizationId, person.userId, { enabled: false })
    expect(await readReport(person)).toEqual(before)

    await changeSelection(person, { keepImporting: false })
    await saveSettings(person.organizationId, person.userId, { enabled: true })
    await sweepGleanImports(new Date(Date.now() + 48 * HOUR_MS))

    expect((await runRow(parked.id)).status).toBe('canceled')
    expect(dispatched).toEqual([])
    expect(await importOf(person)).toMatchObject({ keepImporting: false, importedCount: 2 })
  })

  it('counts a person as having imported when they stop a first import halfway', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    glean.beforeRead = async ({ externalId }) => {
      if (externalId !== 'a') return
      await vi.waitFor(async () => expect(await filesIn(person.workspaceId)).toHaveLength(1), {
        timeout: 10_000,
      })
      await saveSettings(person.organizationId, person.userId, { enabled: false })
    }
    await run(person, 'manual')
    expect((await importOf(person)).firstImportedAt).toBeNull()

    await changeSelection(person, { keepImporting: false })

    expect(await importOf(person)).toMatchObject({
      importedCount: 1,
      firstImportedAt: expect.any(Date),
    })
  })

  it('does not end an import the person is running when they stop what goes on by itself', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const { run: started } = await startRun(person, 'manual')

    await changeSelection(person, { keepImporting: false })

    expect((await finish(started.id)).status).toBe('completed')
    expect((await importOf(person)).nextRunAt).toBeNull()
  })
})

describe('when a person cannot be imported', () => {
  it('reads nothing once their organization has no Sim Search, and looks again a day later', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'manual')
    glean.items.push(document('b'))
    glean.opened = 0
    withheld.search = true

    expect(await run(person, 'scheduled')).toMatchObject({ status: 'failed', error: 'search_off' })
    expect(glean.opened).toBe(0)
    const { nextRunAt } = await importOf(person)
    expect(nextRunAt?.getTime()).toBeGreaterThan(Date.now() + 23 * HOUR_MS)

    withheld.search = false
    await run(person, 'scheduled')
    expect(await filesIn(person.workspaceId)).toHaveLength(2)
  })

  it('asks them to reconnect once, keeps what is due, and looks again within the day', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'manual')
    glean.items.push(document('b'))
    glean.status = 'needs_reauth'

    const failed = await run(person, 'scheduled')
    const first = await importOf(person)
    expect(failed).toMatchObject({ status: 'failed', error: 'needs_reauth' })
    expect(first.nextRunAt?.getTime()).toBeLessThan(Date.now() + 7 * HOUR_MS)
    await run(person, 'scheduled')
    expect((await importOf(person)).signInLostAt).toEqual(first.signInLostAt)
    expect((await itemsOf(person)).a).toMatchObject({ status: 'imported', goneAt: null })

    glean.status = 'connected'
    await run(person, 'scheduled')
    expect((await importOf(person)).signInLostAt).toBeNull()
    expect(await filesIn(person.workspaceId)).toHaveLength(2)
  })

  it('goes on by itself after a first import whose sign-in was lost halfway', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    glean.beforeRead = async ({ externalId }) => {
      if (externalId !== 'a') return
      await vi.waitFor(async () => expect(await filesIn(person.workspaceId)).toHaveLength(1), {
        timeout: 10_000,
      })
      throw new ConnectorSourceError('Signed out', 401, 'authorization')
    }

    expect(await run(person, 'manual')).toMatchObject({ status: 'failed', error: 'needs_reauth' })
    expect((await itemsOf(person)).a).toMatchObject({ status: 'found', pending: true })
    expect(await importOf(person)).toMatchObject({
      importedCount: 1,
      firstImportedAt: expect.any(Date),
      lastRunCompletedAt: null,
    })

    glean.beforeRead = () => {}
    await sweepGleanImports(new Date(Date.now() + 7 * HOUR_MS))
    expect(dispatched).toHaveLength(1)
    await finish(dispatched[0])
    expect(await filesIn(person.workspaceId)).toHaveLength(2)
  })

  it('refuses a sign-in as someone else, whose Glean would make every item look gone', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'manual')
    glean.personId = 'someone-else'
    glean.items = []

    const failed = await run(person, 'manual')

    expect(failed).toMatchObject({ status: 'failed', error: 'different_glean_person' })
    expect((await itemsOf(person)).a.goneAt).toBeNull()
  })

  it('refuses another company’s Glean that knows them by the same account', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'manual')
    glean.host = 'elsewhere-be.glean.com'
    glean.items = []

    const failed = await run(person, 'manual')

    expect(failed).toMatchObject({ status: 'failed', error: 'different_glean_host' })
    expect((await itemsOf(person)).a.goneAt).toBeNull()
  })

  it.each([
    ['another company’s Glean', { host: 'elsewhere-be.glean.com' }],
    ['someone else’s Glean', { personId: 'someone-else' }],
  ])('starts over with theirs after only a look at %s', async (_case, wrong) => {
    const person = await addPerson()
    const right = { host: glean.host, personId: glean.personId }
    Object.assign(glean, wrong)
    glean.items = [document('wrong')]
    await run(person, 'preview')
    Object.assign(glean, right)
    glean.items = [document('a')]

    expect(await run(person, 'preview')).toMatchObject({ status: 'completed' })
    expect(Object.keys(await itemsOf(person))).toEqual(['a'])
    expect(await run(person, 'manual')).toMatchObject({ status: 'completed' })
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
  })

  it('brings everything but files until they have a workspace, and then the files', async () => {
    const person = await addPerson({ withWorkspace: false })
    glean.items = [
      document('a'),
      {
        kind: 'meeting',
        externalId: 'm',
        versionKey: '1',
        title: 'Standup',
        ownedByCaller: true,
        attendees: [],
        parts: { notes: { externalId: 'm', versionKey: '1', markdown: 'Notes' } },
      },
    ]
    await run(person, 'manual')
    const items = await itemsOf(person)
    expect(items.m.status).toBe('imported')
    expect(items.a).toMatchObject({ status: 'waiting', reason: 'no_personal_workspace' })
    expect(glean.reads).toEqual(['m'])

    const workspaceId = await addPersonalWorkspace(person)
    await run(person, 'scheduled')

    expect(named(await filesIn(workspaceId))).toEqual(['Document a.md'])
  })

  it('writes nothing more for someone who leaves midway, and nothing twice if they return', async () => {
    const person = await addPerson()
    const colleague = { ...person, userId: await addMember(person.organizationId, 'owner') }
    glean.items = [document('a')]
    await run(colleague, 'preview')
    await run(person, 'manual')
    glean.items.push(document('b'))
    const { run: started } = await startRun(person, 'manual')
    glean.beforeRead = async () => {
      await leave(person)
    }

    await workOnRun(started.id)

    expect((await runRow(started.id)).status).toBe('canceled')
    expect(await importOf(person)).toMatchObject({
      keepImporting: false,
      nextRunAt: null,
      ownerLeftAt: expect.any(Date),
    })
    expect((await itemsOf(person)).b.status).toBe('found')
    expect((await importOf(colleague)).ownerLeftAt).toBeNull()
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
    await expect(startRun(person, 'manual')).rejects.toMatchObject({ code: 'not_found' })

    await comeBack(person)
    expect(await ensureMemberWorkspace(person)).toBe('restored')
    glean.beforeRead = () => {}
    glean.reads = []
    await run(person, 'manual')
    expect(glean.reads).toEqual(['b'])
    expect((await importOf(person)).ownerLeftAt).toBeNull()
  })
})

describe('scheduled runs', () => {
  const sweepLater = (hours: number) => sweepGleanImports(new Date(Date.now() + hours * HOUR_MS))

  it('start a day after an import, and never before the person has asked for one', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'preview')
    await sweepLater(48)
    expect(dispatched).toEqual([])
    expect(await importOf(person)).toMatchObject({
      firstImportedAt: null,
      lastRunCompletedAt: null,
    })

    await run(person, 'manual')
    await sweepLater(23)
    expect(dispatched).toEqual([])
    await sweepLater(25)
    expect(dispatched).toHaveLength(1)
    expect(await runRow(dispatched[0])).toMatchObject({ trigger: 'scheduled', status: 'queued' })
  })

  it('start once, though another sweep found them due as well', async () => {
    const person = await addPerson()
    await run(person, 'manual')
    expect((await run(person, 'scheduled')).status).toBe('completed')

    await expect(startRun(person, 'scheduled')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('are not held up by people whose last run is still going', async () => {
    const { organizationId, ...person } = await addPerson()
    const due = { organizationId, userId: person.userId }
    await run(due, 'manual')
    const busy = await Promise.all(Array.from({ length: 200 }, () => addMember(organizationId)))
    const imports = busy.map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      source: IMPORT_SOURCE,
      nextRunAt: ago(DAY_MS),
    }))
    await db.insert(sourceImport).values(imports)
    await db.insert(sourceImportRun).values(
      imports.map(({ id }) => ({
        id: generateId(),
        importId: id,
        trigger: 'manual',
        status: 'running' as const,
        heartbeatAt: new Date(Date.now() + 25 * HOUR_MS),
      }))
    )

    await sweepLater(25)

    expect(dispatched).toHaveLength(1)
    expect(await runRow(dispatched[0])).toMatchObject({ importId: (await importOf(due)).id })
  })

  it.each([
    ['imports that are off', false, IMPORT_SOURCE],
    ['imports from another source', true, OTHER],
  ])('are not held up by %s', async (_, enabled, source) => {
    const due = await addPerson()
    await run(due, 'manual')
    const { organizationId } = await addPerson({ settings: false })
    await db.insert(sourceImportSettings).values({ organizationId, source, enabled })
    const others = await Promise.all(Array.from({ length: 200 }, () => addMember(organizationId)))
    await db.insert(sourceImport).values(
      others.map((userId) => ({
        id: generateId(),
        organizationId,
        userId,
        source,
        nextRunAt: ago(DAY_MS),
      }))
    )

    await sweepLater(25)

    expect(dispatched).toHaveLength(1)
    expect(await runRow(dispatched[0])).toMatchObject({ importId: (await importOf(due)).id })
  })

  it('are not held up by imports of people who are no longer members', async () => {
    const due = await addPerson()
    await run(due, 'manual')
    const { organizationId } = due
    const gone = await Promise.all(Array.from({ length: 200 }, () => addMember(organizationId)))
    await db.insert(sourceImport).values(
      gone.map((userId) => ({
        id: generateId(),
        organizationId,
        userId,
        source: IMPORT_SOURCE,
        nextRunAt: ago(DAY_MS),
      }))
    )
    await db.delete(member).where(inArray(member.userId, gone))

    await sweepLater(25)

    expect(dispatched).toHaveLength(1)
  })

  it('follow the interval, and a new one moves what is already scheduled', async () => {
    const person = await addPerson()
    const { organizationId, userId } = person
    const days = async () =>
      Math.round((((await importOf(person)).nextRunAt?.getTime() ?? 0) - Date.now()) / HOUR_MS) / 24
    const every = (count: number) =>
      saveSettings(organizationId, userId, { syncIntervalMinutes: count * 24 * 60 })
    await run(person, 'manual')
    expect(await days()).toBe(1)

    await every(7)
    expect(await days()).toBe(7)
    await run(person, 'manual')
    expect(await days()).toBe(7)
    await every(2)
    expect(await days()).toBe(2)

    const ranDaysAgo = (count: number) =>
      db
        .update(sourceImport)
        .set({ nextRunAt: new Date(Date.now() + (2 - count) * DAY_MS) })
        .where(ownImport(person))
    await ranDaysAgo(1.5)
    await every(1)
    expect(await days(), 'due already by the new interval').toBeCloseTo(0)
    await sweepLater(0.1)
    expect(dispatched).toHaveLength(1)
  })

  it('keep looking soon for someone who has to sign in again, whatever the interval', async () => {
    const person = await addPerson()
    await run(person, 'manual')
    glean.status = 'needs_reauth'
    await run(person, 'scheduled')
    const { nextRunAt } = await importOf(person)

    await saveSettings(person.organizationId, person.userId, { syncIntervalMinutes: 7 * 24 * 60 })

    expect((await importOf(person)).nextRunAt).toEqual(nextRunAt)
  })

  it('go by the new interval when a run ends as it is being changed', async () => {
    for (let round = 0; round < 5; round++) {
      const person = await addPerson()
      const { run: started } = await startRun(person, 'manual')

      await Promise.all([
        finish(started.id),
        saveSettings(person.organizationId, person.userId, { syncIntervalMinutes: 7 * 24 * 60 }),
      ])

      const { nextRunAt } = await importOf(person)
      expect(nextRunAt?.getTime()).toBeGreaterThan(Date.now() + 6 * DAY_MS)
    }
  })

  it('wait while the import is off, or the person has turned them off', async () => {
    const [waiting, off] = [await addPerson(), await addPerson()]
    for (const person of [waiting, off]) await run(person, 'manual')
    await saveSettings(waiting.organizationId, waiting.userId, { enabled: false })
    await changeSelection(off, { keepImporting: false })

    await sweepLater(48)

    expect(dispatched).toEqual([])
    await expect(startRun(off, 'scheduled'), 'turned off since it was found due').rejects.toThrow()

    await saveSettings(waiting.organizationId, waiting.userId, { enabled: true })
    await sweepLater(48)
    expect(dispatched, 'what came due meanwhile').toHaveLength(1)
  })
})

/** Runs of as many members that have waited for a worker for a day. */
async function addWaitingRuns(organizationId: string, count: number): Promise<void> {
  const waiting = await Promise.all(Array.from({ length: count }, () => addMember(organizationId)))
  const imports = waiting.map((userId) => ({
    id: generateId(),
    organizationId,
    userId,
    source: IMPORT_SOURCE,
  }))
  await db.insert(sourceImport).values(imports)
  await db.insert(sourceImportRun).values(
    imports.map(({ id }) => ({
      id: generateId(),
      importId: id,
      trigger: 'manual',
      heartbeatAt: ago(DAY_MS),
      createdAt: ago(DAY_MS),
    }))
  )
}

describe('a run whose worker is gone', () => {
  it('is picked up by the sweep, and one that has a worker is not', async () => {
    const [silent, busy, fresh] = [await addPerson(), await addPerson(), await addPerson()]
    const { run: lost } = await startRun(silent, 'manual')
    const { run: working } = await startRun(busy, 'manual')
    await startRun(fresh, 'manual')
    await abandon(lost.id)
    await db
      .update(sourceImportRun)
      .set({ status: 'running' })
      .where(eq(sourceImportRun.id, working.id))

    await sweepGleanImports()

    expect(dispatched).toEqual([lost.id])
  })

  it('is picked up before any number that only wait in their queue', async () => {
    const person = await addPerson()
    const { run: lost } = await startRun(person, 'manual')
    await abandon(lost.id)
    await addWaitingRuns(person.organizationId, 200)

    await sweepGleanImports()

    expect(dispatched).toContain(lost.id)
  })

  it('is not kept waiting by another organization with more of them than a sweep takes', async () => {
    const other = await addPerson()
    const { run: waiting } = await startRun(other, 'manual')
    await db
      .update(sourceImportRun)
      .set({ heartbeatAt: ago(HOUR_MS) })
      .where(eq(sourceImportRun.id, waiting.id))
    await addWaitingRuns((await addPerson()).organizationId, 200)

    await sweepGleanImports()

    expect(dispatched).toContain(waiting.id)
  })
})

describe('an organization that never turned the import on', () => {
  it('starts nothing, reminds nobody and keeps no record of anyone', async () => {
    const person = await addPerson({ settings: false })

    for (const trigger of ['preview', 'manual', 'retry', 'scheduled'] as const) {
      await expect(startRun(person, trigger)).rejects.toMatchObject({ code: 'conflict' })
    }
    await expect(remindMembers(person.organizationId)).rejects.toMatchObject({ code: 'conflict' })
    await expect(changeSelection(person, { keepImporting: false })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await importOf(person)).toBeUndefined()
    expect(await readSettings(person.organizationId)).toBeNull()

    const saved = await saveSettings(person.organizationId, person.userId, {
      syncIntervalMinutes: 7 * 24 * 60,
    })
    expect(saved).toMatchObject({ enabled: false, source: IMPORT_SOURCE })
  })
})

describe('an empty answer from Glean', () => {
  const shared = (id: string) => document(id, { ownedByCaller: false })
  const gone = async (person: GleanImportPerson) =>
    Object.values(await itemsOf(person))
      .filter(({ goneAt }) => goneAt !== null)
      .map(({ externalId }) => externalId)

  it('is not believed where there were items, and all of it is listed again next time', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    await run(person, 'manual')
    const report = await readReport(person)
    glean.items = []

    expect((await run(person, 'manual')).status).toBe('completed')
    expect(await gone(person)).toEqual([])
    expect((await readReport(person)).sections).toEqual(report.sections)

    glean.items = [document('a')]
    glean.discoveries = []
    await run(person, 'scheduled')
    expect(glean.discoveries.filter(({ kind }) => kind === 'artifact')).toEqual([
      { kind: 'artifact', page: expect.not.objectContaining({ since: expect.any(Date) }) },
    ])
    expect(await gone(person), 'an answer with something in it is').toEqual(['b'])
  })

  it('is weighed for each section by itself', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b'), shared('x'), shared('y')]
    await run(person, 'preview')

    glean.items = [document('a')]
    await run(person, 'preview')
    expect(await gone(person)).toEqual(['b'])

    glean.items = [document('a'), shared('x')]
    await run(person, 'preview')
    expect((await gone(person)).sort()).toEqual(['b', 'y'])
  })

  it('is only that when Glean named nothing, not when there was no room for what it named', async () => {
    const person = await addPerson()
    await run(person, 'preview')
    const { id: importId } = await importOf(person)
    await db.insert(sourceImportItem).values(
      Array.from({ length: 5_000 }, (_, n) => ({
        id: generateId(),
        importId,
        kind: 'artifact' as const,
        section: 'shared_artifact' as const,
        externalId: `old-${n}`,
        versionKey: 'v1',
        title: 'Old',
        ownedByCaller: false,
        selected: false,
        sortAt: ago(DAY_MS),
      }))
    )
    glean.items = [shared('new')]

    await run(person, 'preview')
    expect(await gone(person)).toHaveLength(5_000)
    await run(person, 'preview')
    expect((await itemsOf(person)).new).toBeDefined()
  })

  it('means nothing where there never was anything, or when asked only for what changed', async () => {
    const person = await addPerson()
    await run(person, 'manual')
    glean.items = [document('old', { updatedAt: ago(10 * DAY_MS) })]
    await run(person, 'manual')

    await run(person, 'scheduled')
    glean.discoveries = []
    await run(person, 'scheduled')

    expect(await gone(person)).toEqual([])
    expect(glean.discoveries.at(-1)?.page.since).toBeInstanceOf(Date)
  })
})

describe('what a stopped run came to', () => {
  it('is counted until a later run begins, and never by a worker that was replaced', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    await run(person, 'preview')
    const { run: started } = await startRun(person, 'manual')
    const claimed = await claimRun(started.id)
    if (!claimed) throw new Error('The run was not claimed')
    const { lease } = claimed
    const cancel = { status: 'canceled', counts: {} } as const
    await db.update(sourceImportRun).set(cancel).where(eq(sourceImportRun.id, started.id))

    await recordLastCounts({ ...lease, lease: lease.lease - 1 })
    expect((await runRow(started.id)).counts).toEqual({})
    await recordLastCounts(lease)
    expect((await runRow(started.id)).counts).toMatchObject({ artifact: { selected: 1 } })

    await db.update(sourceImportRun).set(cancel).where(eq(sourceImportRun.id, started.id))
    await startRun(person, 'manual')
    await recordLastCounts(lease)
    expect((await runRow(started.id)).counts).toEqual({})
  })
})

describe('what Glean did not open', () => {
  const unopened = async (person: GleanImportPerson) =>
    Object.fromEntries(
      (await readReport(person)).sections.map(({ section, unopened }) => [section, unopened])
    )

  /** Meetings listed a page at a time, with how many recordings each page could not open. */
  function listMeetings(pages: number[], coverage: 'full' | 'since' = 'since') {
    glean.changeDiscovery = (result) => {
      if (glean.discoveries.at(-1)?.kind !== 'meeting') return result
      const at = Number(glean.discoveries.at(-1)?.page.cursor ?? 0)
      const hasMore = at + 1 < pages.length
      const nextCursor = hasMore ? String(at + 1) : undefined
      return { ...result, refs: [], coverage, hasMore, nextCursor, unopened: pages[at] }
    }
  }

  it('ends a preview past a failed second meeting page at once, with what it listed', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    listMeetings([100, 1])
    glean.beforeDiscover = (kind, { cursor }) => {
      if (kind === 'meeting' && cursor) {
        throw new ConnectorSourceError('Down', 503, 'provider_unavailable')
      }
    }
    const { run: started } = await startRun(person, 'preview')

    expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
    expect(await runRow(started.id)).toMatchObject({
      status: 'failed',
      error: 'glean_unavailable',
      progress: { unlisted: ['meeting'] },
      counts: { artifact: { found: 1 } },
    })
    expect(readDiscoveryState((await importOf(person)).discoveryState).meeting).toBeUndefined()
  })

  it.each(['manual', 'scheduled'] as const)(
    'lists meetings again after a wait in a %s run',
    async (trigger) => {
      const person = await addPerson()
      await run(person, 'manual')
      let attempts = 0
      glean.beforeDiscover = (kind) => {
        if (kind !== 'meeting' || attempts++ > 0) return
        throw new ConnectorSourceError('Down', 503, 'provider_unavailable')
      }
      expect(await run(person, trigger)).toMatchObject({ status: 'completed' })
      expect(attempts).toBe(2)
    }
  )

  it('still stops the whole import when meeting discovery loses authorization', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    glean.beforeDiscover = (kind) => {
      if (kind === 'meeting') throw new ConnectorSourceError('Signed out', 401, 'authorization')
    }
    expect(await run(person, 'manual')).toMatchObject({ status: 'failed', error: 'needs_reauth' })
    expect(await filesIn(person.workspaceId)).toHaveLength(0)
  })

  it('is in the report from the latest listing that ended, complete or not', async () => {
    const person = await addPerson()
    listMeetings([2, 1])
    await run(person, 'preview')
    expect(await unopened(person)).toMatchObject({ meeting: 3, artifact: 0, shared_artifact: 0 })

    glean.beforeDiscover = (kind, { cursor }) => {
      if (kind === 'meeting' && cursor) throw throttled()
    }
    listMeetings([9, 9])
    await run(person, 'manual')
    expect((await unopened(person)).meeting, 'a listing cut short says nothing').toBe(3)

    glean.beforeDiscover = () => {}
    listMeetings([0], 'full')
    await run(person, 'scheduled')
    expect((await unopened(person)).meeting).toBe(0)
  })

  it('is not counted twice when the listing has to start over', async () => {
    const person = await addPerson()
    let refused = false
    glean.beforeDiscover = (kind, { cursor }) => {
      if (kind !== 'meeting' || !cursor || refused) return
      refused = true
      throw new ConnectorSourceError('Unknown cursor', 400, 'request_rejected')
    }
    listMeetings([3, 1])

    await run(person, 'preview')

    expect((await unopened(person)).meeting).toBe(4)
  })

  it('is none where a listing was saved before it was counted', async () => {
    const person = await addPerson()
    await run(person, 'preview')
    await db
      .update(sourceImport)
      .set({ discoveryState: { meeting: { listedAt: new Date().toISOString() } } })
      .where(ownImport(person))

    expect((await unopened(person)).meeting).toBe(0)
  })
})

describe('the records of someone who left', () => {
  const daysLater = (days: number) => sweepGleanImports(new Date(Date.now() + days * DAY_MS))

  /** Someone who imported a document and then left, in an organization that goes on. */
  async function someoneWhoLeft() {
    const person = await addPerson()
    await addMember(person.organizationId, 'owner')
    glean.items = [document('a')]
    await run(person, 'manual')
    await leave(person)
    return person
  }

  it('are not scheduled again by a change that was on its way when they left', async () => {
    const person = await someoneWhoLeft()

    await expect(changeSelection(person, { keepImporting: true })).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(await importOf(person)).toMatchObject({ keepImporting: false, nextRunAt: null })
  })

  it('are kept for 30 days and then deleted, with nothing of what came over', async () => {
    const person = await someoneWhoLeft()

    await daysLater(29)
    expect(await importOf(person)).toBeDefined()
    expect(Object.keys(await itemsOf(person))).toEqual(['a'])

    await daysLater(31)
    expect(await importOf(person)).toBeUndefined()
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
  })

  it('are kept for someone who came back, though they never opened the import', async () => {
    const person = await someoneWhoLeft()
    await comeBack(person)

    await daysLater(31)

    expect(Object.keys(await itemsOf(person))).toEqual(['a'])
    expect((await importOf(person)).ownerLeftAt).toBeNull()
  })

  it('are kept from the last time they left', async () => {
    const person = await someoneWhoLeft()
    await db
      .update(sourceImport)
      .set({ ownerLeftAt: ago(20 * DAY_MS) })
      .where(ownImport(person))
    await comeBack(person)
    await leave(person)

    await daysLater(11)
    expect(await importOf(person)).toBeDefined()
    await daysLater(31)
    expect(await importOf(person)).toBeUndefined()
  })

  it('go in the organization they left and not in another they are in', async () => {
    const person = await someoneWhoLeft()
    const elsewhere = { organizationId: (await addPerson()).organizationId, userId: person.userId }
    await comeBack(elsewhere)
    await run(elsewhere, 'preview')

    await daysLater(31)

    expect(await importOf(person)).toBeUndefined()
    expect(Object.keys(await itemsOf(elsewhere))).toEqual(['a'])
  })

  it('are not deleted from under someone who is coming back at that moment', async () => {
    const person = await someoneWhoLeft()
    const [locked, commit] = [createDeferred<void>(), createDeferred<void>()]
    const returning = db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, person.organizationId)
      locked.resolve()
      await commit.promise
      const { organizationId, userId } = person
      await tx.insert(member).values({ id: generateId(), organizationId, userId, role: 'member' })
    })
    await locked.promise
    const sweeping = daysLater(31)
    try {
      await waitForBlockedQuery()
    } finally {
      commit.resolve()
    }
    await Promise.all([sweeping, returning])

    expect(Object.keys(await itemsOf(person))).toEqual(['a'])
  })
})

describe('runs that ended long ago', () => {
  type RunValues = Partial<typeof sourceImportRun.$inferInsert>
  const days = (count: number) => ago(count * DAY_MS)

  /** An import with these runs. One that says nothing else was completed on the day it began. */
  async function importWithRuns(
    runs: RunValues[],
    values: Partial<typeof sourceImport.$inferInsert> = {}
  ): Promise<string> {
    const { organizationId, userId } = await addPerson({ withWorkspace: false })
    const importId = generateId()
    await db
      .insert(sourceImport)
      .values({ id: importId, organizationId, userId, source: IMPORT_SOURCE, ...values })
    await db.insert(sourceImportRun).values(
      runs.map((run) => ({
        id: generateId(),
        importId,
        trigger: 'scheduled',
        status: 'completed' as const,
        completedAt: run.createdAt,
        ...run,
      }))
    )
    return importId
  }

  const runIds = async (importId: string) =>
    (
      await db
        .select({ id: sourceImportRun.id })
        .from(sourceImportRun)
        .where(eq(sourceImportRun.importId, importId))
        .orderBy(sourceImportRun.createdAt, sourceImportRun.id)
    ).map(({ id }) => id)

  /** A run of each trigger and age, and whether it outlives the sweep. */
  it.each<[string, [trigger: GleanImportRunTrigger, age: number, kept: boolean][]]>([
    [
      'all but those of the last 30 days',
      [
        ['manual', 50, false],
        ['preview', 45, false],
        ['scheduled', 31, false],
        ['scheduled', 29, true],
        ['scheduled', 1, true],
      ],
    ],
    [
      'all but the latest where every one is old',
      [
        ['preview', 60, false],
        ['manual', 50, false],
        ['scheduled', 40, true],
      ],
    ],
    [
      'all but the latest and the latest import where the newest are previews',
      [
        ['manual', 70, false],
        ['scheduled', 60, true],
        ['preview', 50, false],
        ['preview', 40, true],
      ],
    ],
    [
      'all but the latest where there are only previews',
      [
        ['preview', 50, false],
        ['preview', 40, true],
      ],
    ],
  ])('go, %s', async (_, runs) => {
    const rows = runs.map(([trigger, age]) => ({
      id: generateId(),
      trigger,
      createdAt: days(age),
    }))
    const importId = await importWithRuns(rows)

    await sweepGleanImports()

    expect(await runIds(importId)).toEqual(
      rows.filter((_, index) => runs[index][2]).map(({ id }) => id)
    )
  })

  it('go by which of two begun at once the pages take for the latest', async () => {
    const createdAt = days(40)
    const importId = await importWithRuns([{ createdAt }, { createdAt }, { createdAt }])
    const latest = await readLatestRun(importId)

    await sweepGleanImports()

    expect(await runIds(importId)).toEqual([latest?.id])
  })

  it('leave one that has not ended, whatever came after it', async () => {
    const importId = await importWithRuns([
      { createdAt: days(90), status: 'paused', completedAt: null, heartbeatAt: new Date() },
      { createdAt: days(1) },
    ])

    await sweepGleanImports()

    expect(await runIds(importId)).toHaveLength(2)
  })

  it('are counted from when they ended, not from when they began', async () => {
    const importId = await importWithRuns([
      { createdAt: days(90), completedAt: days(2) },
      { createdAt: days(1) },
    ])

    await sweepGleanImports()

    expect(await runIds(importId)).toHaveLength(2)
  })

  it('go a batch at a time until none is left', async () => {
    const importId = await importWithRuns(
      Array.from({ length: 1_501 }, (_, index) => ({ createdAt: days(1_600 - index) }))
    )

    await sweepGleanImports()
    expect(await runIds(importId)).toHaveLength(501)

    await sweepGleanImports()
    expect(await runIds(importId)).toHaveLength(1)
  })

  it('are not waited for while someone else holds one', async () => {
    const held = generateId()
    const importId = await importWithRuns([
      { id: held, createdAt: days(50) },
      { createdAt: days(40) },
      { createdAt: days(1) },
    ])
    const latest = (await runIds(importId))[2]

    const [locked, release] = [createDeferred<void>(), createDeferred<void>()]
    const holding = db.transaction(async (tx) => {
      await tx.select().from(sourceImportRun).where(eq(sourceImportRun.id, held)).for('update')
      locked.resolve()
      await release.promise
    })
    await locked.promise
    try {
      await sweepGleanImports()
      expect(await runIds(importId)).toEqual([held, latest])
    } finally {
      release.resolve()
    }
    await holding

    await sweepGleanImports()
    expect(await runIds(importId)).toEqual([latest])
  })

  it('stay with an import from another source', async () => {
    const importId = await importWithRuns([{ createdAt: days(50) }, { createdAt: days(1) }], {
      source: OTHER,
    })

    await sweepGleanImports()

    expect(await runIds(importId)).toHaveLength(2)
  })

  it('keep nothing else from being swept when they cannot be deleted', async () => {
    const importId = await importWithRuns([{ createdAt: days(50) }, { createdAt: days(2) }], {
      nextRunAt: ago(HOUR_MS),
    })
    const lost = generateId()
    await importWithRuns([
      { id: lost, createdAt: days(1), status: 'running', completedAt: null, heartbeatAt: days(1) },
    ])
    await db.execute(sql`
      CREATE FUNCTION refuse_run_delete() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`)
    await db.execute(sql`
      CREATE TRIGGER refuse_run_delete BEFORE DELETE ON source_import_run
      FOR EACH ROW EXECUTE FUNCTION refuse_run_delete()`)
    try {
      await sweepGleanImports()
    } finally {
      await db.execute(sql`DROP FUNCTION refuse_run_delete() CASCADE`)
    }

    const runs = await runIds(importId)
    expect(runs).toHaveLength(3)
    expect(dispatched).toEqual([lost, runs[2]])
  })
})

describe('the same person’s import from another source', () => {
  it('is never touched, counted or worked on by this one, and goes when they leave', async () => {
    const person = await addPerson()
    const { organizationId, userId } = person
    const admin = await addMember(organizationId, 'owner')
    const importId = generateId()
    const runId = generateId()
    await db
      .insert(sourceImportSettings)
      .values({ organizationId, source: OTHER, enabled: true, syncIntervalMinutes: 60 })
    await db.insert(sourceImport).values({
      id: importId,
      organizationId,
      userId,
      source: OTHER,
      connectedAt: ago(DAY_MS),
      firstImportedAt: ago(DAY_MS),
      lastRemindedAt: ago(HOUR_MS),
      nextRunAt: ago(DAY_MS),
      importedCount: 7,
    })
    await db.insert(sourceImportRun).values({
      id: runId,
      importId,
      trigger: 'scheduled',
      heartbeatAt: ago(DAY_MS),
    })
    await db.insert(sourceImportItem).values({
      id: generateId(),
      importId,
      kind: 'artifact',
      section: 'artifact',
      externalId: 'a',
      versionKey: 'v1',
      title: 'Theirs',
      ownedByCaller: true,
      selected: true,
      status: 'failed',
      sortAt: ago(DAY_MS),
    })
    const rows = async () => ({
      settings: await db
        .select()
        .from(sourceImportSettings)
        .where(
          and(
            eq(sourceImportSettings.organizationId, organizationId),
            eq(sourceImportSettings.source, OTHER)
          )
        ),
      import: await db.select().from(sourceImport).where(eq(sourceImport.id, importId)),
      runs: await db.select().from(sourceImportRun).where(eq(sourceImportRun.importId, importId)),
      items: await db
        .select()
        .from(sourceImportItem)
        .where(eq(sourceImportItem.importId, importId)),
    })
    const before = await rows()

    expect(await importOf(person), 'nothing of this source yet').toBeUndefined()
    expect(await readReport(person)).toMatchObject({ sections: [] })
    expect(await readAdoption(organizationId)).toMatchObject({ connected: 0, imported: 0 })
    expect(await remindMembers(organizationId)).toMatchObject({ reminded: 2 })

    glean.items = [document('a'), document('b')]
    expect((await run(person, 'manual')).status).toBe('completed')
    const mine = Object.values(await itemsOf(person))
    expect(mine.map(({ title, status }) => [title, status])).toEqual([
      ['Document a', 'imported'],
      ['Document b', 'imported'],
    ])
    await changeSelection(person, {
      sections: [{ section: 'artifact', mode: 'only_selected' }],
      keepImporting: false,
    })
    await changeSelection(person, { keepImporting: true })
    await run(person, 'retry')
    await saveSettings(organizationId, admin, { enabled: false, syncIntervalMinutes: 7 * 24 * 60 })
    await saveSettings(organizationId, admin, { enabled: true })
    expect(await claimRun(runId)).toBeNull()
    expect(await workOnRun(runId)).toEqual({ next: 'nothing' })
    await sweepGleanImports()
    expect(dispatched).toEqual([])
    glean.beforeOpen = () => {
      throw new GleanRegistrationError()
    }
    await run(person, 'manual')
    expect(await readAdoption(organizationId)).toMatchObject({ imported: 1, enabled: false })

    expect(await rows()).toEqual(before)

    await leave(person)
    expect(await rows()).toMatchObject({
      import: [{ keepImporting: false, nextRunAt: null, ownerLeftAt: expect.any(Date) }],
      runs: [{ status: 'canceled' }],
      items: before.items,
    })
    await sweepGleanImports(new Date(Date.now() + 31 * DAY_MS))
    expect(await rows()).toEqual({ settings: before.settings, import: [], runs: [], items: [] })
    expect(await importOf(person)).toBeUndefined()
  })
})

describe('a person whose organization withholds files', () => {
  it('has them wait unread, and gets them once files are back', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    withheld.files = true
    await run(person, 'manual')

    expect((await itemsOf(person)).a).toMatchObject({ status: 'waiting', reason: 'files_off' })
    expect((await importOf(person)).destinations).toEqual({})
    expect(glean.reads).toEqual([])

    withheld.files = false
    await run(person, 'scheduled')
    expect(named(await filesIn(person.workspaceId))).toEqual(['Document a.md'])
  })

  it('has what was being read just then wait as well', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    glean.beforeRead = () => {
      withheld.files = true
    }
    await run(person, 'manual')

    expect((await itemsOf(person)).a).toMatchObject({ status: 'waiting', reason: 'files_off' })
  })
})

describe('the storage files take up', () => {
  it('is checked against its limit once for each batch written', async () => {
    const person = await addPerson()
    glean.items = Array.from({ length: 14 }, (_, n) => document(`item-${n}`))

    await run(person, 'manual')

    expect(storageChecks).toEqual([person.workspaceId, person.workspaceId])
  })
})

describe('a kind the organization does not have', () => {
  it('is neither listed nor imported', async () => {
    const person = await addPerson()
    wiring.kinds = [importWith(artifactFileWriter, { isAvailable: async () => false })]
    glean.items = [document('a')]

    expect((await run(person, 'manual')).status).toBe('completed')

    expect(glean.discoveries).toEqual([])
    expect(await itemsOf(person)).toEqual({})
  })
})

describe('reminding people', () => {
  it('reaches only members who have not imported, and not again for a few days', async () => {
    const person = await addPerson()
    const { organizationId } = person
    const done = { organizationId, userId: await addMember(organizationId) }
    await addPerson()
    await addPersonalWorkspace(done)
    await run(done, 'manual')
    const remind = (now?: Date) => remindMembers(organizationId, now)

    expect(await remind()).toEqual({ reminded: 1, skipped: 0, hasMore: false })
    expect(await remind()).toEqual({ reminded: 0, skipped: 1, hasMore: false })
    expect(await remind(new Date(Date.now() + 4 * DAY_MS))).toMatchObject({ reminded: 1 })
    const owed = await outboxEvents(GLEAN_IMPORT_NOTICE_EVENT, 'organizationId', organizationId)
    expect(owed.map(({ payload }) => payload)).toEqual(
      Array(2).fill({ kind: 'reminder', organizationId, userId: person.userId })
    )
  })

  it('does not send one that was owed when the import was turned off', async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'Sent' })
    const [off, going] = [await addPerson(), await addPerson()]
    for (const { organizationId } of [off, going]) await remindMembers(organizationId)
    await saveSettings(off.organizationId, off.userId, { enabled: false })

    for (const { organizationId } of [off, going]) {
      const [owed] = await outboxEvents(GLEAN_IMPORT_NOTICE_EVENT, 'organizationId', organizationId)
      await deliver(owed.id, GLEAN_IMPORT_NOTICE_EVENT)
    }

    const [reached] = await db.select().from(user).where(eq(user.id, going.userId))
    expect(emailMailerMockFns.mockSendEmail.mock.calls.map(([email]) => email.to)).toEqual([
      reached.email,
    ])
  })

  it('finds everyone who has yet to import, a batch at a time', async () => {
    const person = await addPerson()
    const { organizationId } = person
    const done = { organizationId, userId: await addMember(organizationId) }
    await addPersonalWorkspace(done)
    await run(done, 'manual')
    const lastRemindedAt = ago(HOUR_MS)
    const recent = await addMember(organizationId)
    await db.insert(sourceImport).values({
      id: generateId(),
      organizationId,
      userId: recent,
      source: IMPORT_SOURCE,
      lastRemindedAt,
    })
    const others = await Promise.all(Array.from({ length: 1_000 }, () => addMember(organizationId)))

    // Neither who has imported nor who was just reminded.
    expect(await readAdoption(organizationId)).toMatchObject({ members: 1_003, remindable: 1_001 })
    expect(await remindMembers(organizationId)).toEqual({
      reminded: 1_000,
      skipped: 1,
      hasMore: true,
    })
    expect(await remindMembers(organizationId)).toMatchObject({ reminded: 1, hasMore: false })
    expect(await remindMembers(organizationId)).toMatchObject({ reminded: 0, hasMore: false })
    expect(await readAdoption(organizationId)).toMatchObject({ remindable: 0 })

    const owed = await outboxEvents(GLEAN_IMPORT_NOTICE_EVENT, 'organizationId', organizationId)
    expect(owed.map(({ payload }) => (payload as { userId: string }).userId).sort()).toEqual(
      [...others, person.userId].sort()
    )
    const [untouched] = await db
      .select({ lastRemindedAt: sourceImport.lastRemindedAt })
      .from(sourceImport)
      .where(and(eq(sourceImport.organizationId, organizationId), eq(sourceImport.userId, recent)))
    expect(untouched).toEqual({ lastRemindedAt })
  })

  it('reminds a person once when several admins ask at the same moment', async () => {
    const { organizationId } = await addPerson({ withWorkspace: false })

    const answers = await Promise.all(
      Array.from({ length: 6 }, () => remindMembers(organizationId))
    )

    expect(answers.filter(({ reminded }) => reminded === 1)).toHaveLength(1)
    const owed = await outboxEvents(GLEAN_IMPORT_NOTICE_EVENT, 'organizationId', organizationId)
    expect(owed).toHaveLength(1)
  })

  it('waits while the import is off, when they could not import', async () => {
    const person = await addPerson()
    await saveSettings(person.organizationId, person.userId, { enabled: false })

    await expect(remindMembers(person.organizationId)).rejects.toMatchObject({ code: 'conflict' })
    expect(await importOf(person)).toBeUndefined()
  })
})
