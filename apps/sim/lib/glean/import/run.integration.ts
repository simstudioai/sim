/**
 * A person's import against real PostgreSQL and storage, with only Glean made up: nothing is lost
 * or doubled by a crash, a second worker, a pause or a throttled Glean, and nobody gets what they
 * left out or deleted.
 */
import { db } from '@sim/db'
import {
  gleanImport,
  gleanImportItem,
  gleanImportRun,
  gleanImportSettings,
  member,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const dispatched = vi.hoisted(() => [] as string[])
const withheld = vi.hoisted(() => ({ files: false }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.hoisted(() => vi.stubEnv('GLEAN_IMPORT_CLEANUP', 'true'))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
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
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))
vi.mock('@/lib/glean/import/dispatch', () => ({
  dispatchRun: async (runId: string) => {
    dispatched.push(runId)
  },
}))

import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { remindMembers } from '@/lib/glean/import/adoption'
import { ownImport } from '@/lib/glean/import/conditions'
import { GLEAN_IMPORT_NOTICE_EVENT, GLEAN_IMPORT_SHUTOFF_EVENT } from '@/lib/glean/import/events'
import { gleanFileWriter } from '@/lib/glean/import/files/writer'
import {
  addPerson,
  addPersonalWorkspace,
  DAY_MS,
  document,
  FakeGlean,
  filesIn,
  importOf,
  itemsOf,
  runRow,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import type { GleanImportRunTrigger } from '@/lib/glean/import/ledger'
import { workOnRun } from '@/lib/glean/import/run'
import { claimRun, startRun } from '@/lib/glean/import/runs'
import { changeSelection } from '@/lib/glean/import/selection'
import { saveSettings } from '@/lib/glean/import/settings'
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
} from '@/lib/meetings/fixtures.test-helpers'
import { ensureMemberWorkspace } from '@/lib/workspaces/member-workspaces/provision'
import { ConnectorSourceError } from '@/connectors/source-error'

withGleanFixtures(storage)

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
  /** The sweep looks after everyone's, so each test starts with nobody's. */
  await db.delete(gleanImport)
  glean = new FakeGlean()
  meetings = new Map()
  dispatched.length = 0
  wiring.source = glean
  wiring.kinds = [importWith(meetingWriter), importWith(gleanFileWriter)]
})

const throttled = () => new ConnectorSourceError('Slow down', 429, 'rate_limit')

/** Works on a run the way its workers would, one after another, however long Glean makes it wait. */
async function finish(runId: string) {
  for (let worker = 0; worker < 20; worker++) {
    await db
      .update(gleanImportRun)
      .set({ progress: sql`${gleanImportRun.progress} - 'resumeAt'` })
      .where(eq(gleanImportRun.id, runId))
    if ((await workOnRun(runId)).next === 'nothing') break
  }
  return runRow(runId)
}

async function run(person: GleanImportPerson, trigger: GleanImportRunTrigger, itemIds?: string[]) {
  if (trigger === 'scheduled') {
    await db
      .update(gleanImport)
      .set({ nextRunAt: ago(1) })
      .where(ownImport(person))
  }
  const { run } = await startRun(person, trigger, { itemIds })
  return finish(run.id)
}

/** What a worker that was killed leaves behind, long enough ago for another to take over. */
const abandon = (runId: string) =>
  db
    .update(gleanImportRun)
    .set({ status: 'running', heartbeatAt: ago(HOUR_MS) })
    .where(eq(gleanImportRun.id, runId))

const named = (files: { name: string }[]) => files.map(({ name }) => name)

const shutOffNow = (person: GleanImportPerson) =>
  db
    .update(gleanImportSettings)
    .set({ shutoffAt: ago(1_000) })
    .where(eq(gleanImportSettings.organizationId, person.organizationId))

describe('a run that is cut short', () => {
  it('goes on from the last page listed and misses nothing', async () => {
    const person = await addPerson()
    glean.pageSize = 2
    glean.items = ['a', 'b', 'c', 'd', 'e'].map((id) => document(id))
    glean.beforeDiscover = (_, { cursor }) => {
      if (cursor === '2') throw new Error('killed')
    }
    const { run: started } = await startRun(person, 'manual')
    await workOnRun(started.id)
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

  it('never writes an item twice, whichever side of the write the worker died on', async () => {
    const person = await addPerson()
    glean.items = ['a', 'b', 'c'].map((id) => document(id))
    const { run: started } = await startRun(person, 'manual')
    glean.beforeRead = async ({ externalId }) => {
      if (externalId !== 'b') return
      /** Long enough for the items beside it to be written. */
      await vi.waitFor(async () => expect(await filesIn(person.workspaceId)).toHaveLength(2))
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
        .update(gleanImportRun)
        .set({ lease: sql`${gleanImportRun.lease} + 1` })
        .where(eq(gleanImportRun.id, started.id))
    }
    for (let worker = 0; worker < 6; worker++) await workOnRun(started.id)

    expect(await runRow(started.id)).toMatchObject({ status: 'failed', error: 'stalled' })
  })
})

describe('one run at a time', () => {
  it('answers two starts at once with the same run', async () => {
    const person = await addPerson()

    const starts = await Promise.all([startRun(person, 'manual'), startRun(person, 'preview')])

    expect(new Set(starts.map(({ run }) => run.id)).size).toBe(1)
    expect(starts.filter(({ started }) => started)).toHaveLength(1)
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
    const owner = { gleanPersonId: 'someone', name: 'Ada Example' }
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

  it('is not taken from a daily run, which asks only for what changed', async () => {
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
    await db.insert(gleanImportItem).values(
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

  it('stays one meeting when its summary appears after its notes', async () => {
    const person = await addPerson()
    glean.items = [meeting({ notes: part('notes') })]
    await run(person, 'manual')

    glean.items = [meeting({ summary: part('summary'), notes: part('notes') })]
    glean.beforeRead = (ref) => {
      /** The record keeps the ID it was first seen under, and Glean now lists it by the other. */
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
    const { write } = gleanFileWriter
    const broken = vi.spyOn(gleanFileWriter, 'write').mockImplementation(async (tx, input) => {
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

describe('trying failed items again', () => {
  async function withFailures(person: GleanImportPerson) {
    glean.items = ['one', 'two', 'slow'].map((id) => document(id))
    const reads = vi.fn()
    glean.beforeRead = ({ externalId }) => {
      if (externalId === 'slow') throw throttled()
    }
    const original = gleanFileWriter.write
    const refuse = vi.spyOn(gleanFileWriter, 'write').mockResolvedValue({
      outcome: 'failed',
      reason: 'rejected',
      detail: 'No',
    })
    await run(person, 'manual')
    refuse.mockRestore()
    expect(gleanFileWriter.write).toBe(original)
    glean.beforeRead = reads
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

  it('leaves out what is too large, unless it is named', async () => {
    const person = await addPerson()
    await withFailures(person)
    const { one } = await itemsOf(person)
    await db
      .update(gleanImportItem)
      .set({ reason: 'too_large' })
      .where(eq(gleanImportItem.id, one.id))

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
    /** Due again by itself, since Glean changed it. */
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

describe('pausing an organization', () => {
  it('stops writes at once, and resuming ends where an undisturbed run would', async () => {
    const person = await addPerson()
    const admin = await addMember(person.organizationId, 'owner')
    glean.items = Array.from({ length: 5 }, (_, index) => document(`item-${index}`))
    const { run: started } = await startRun(person, 'manual')
    let written = -1
    let paused = false
    glean.beforeRead = async () => {
      if (paused) return
      paused = true
      await saveSettings(person.organizationId, admin, { paused: true })
      written = (await filesIn(person.workspaceId)).length
    }

    await workOnRun(started.id)
    expect((await runRow(started.id)).status).toBe('paused')
    expect(await filesIn(person.workspaceId)).toHaveLength(written)
    expect(await workOnRun(started.id)).toEqual({ next: 'nothing' })
    await expect(startRun(person, 'manual')).rejects.toMatchObject({ code: 'conflict' })

    await saveSettings(person.organizationId, admin, { paused: false })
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
    expect((await importOf(person)).reconnectNotifiedAt).toBeNull()
    const notices = await outboxEvents(
      GLEAN_IMPORT_NOTICE_EVENT,
      'organizationId',
      person.organizationId
    )
    expect(notices.map(({ payload }) => payload)).toEqual([
      { kind: 'registration_rejected', organizationId: person.organizationId, userId: admin },
    ])

    glean.beforeOpen = () => {}
    await saveSettings(person.organizationId, admin, { paused: false })
    expect((await finish(mine.id)).status).toBe('completed')
  })
})

describe('when a person cannot be imported', () => {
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
    expect((await importOf(person)).reconnectNotifiedAt).toEqual(first.reconnectNotifiedAt)
    expect((await itemsOf(person)).a).toMatchObject({ status: 'imported', goneAt: null })

    glean.status = 'connected'
    await run(person, 'scheduled')
    expect((await importOf(person)).reconnectNotifiedAt).toBeNull()
    expect(await filesIn(person.workspaceId)).toHaveLength(2)
  })

  it('goes on by itself after a first import whose sign-in was lost halfway', async () => {
    const person = await addPerson()
    glean.items = [document('a'), document('b')]
    glean.beforeRead = async ({ externalId }) => {
      if (externalId !== 'a') return
      await vi.waitFor(async () => expect(await filesIn(person.workspaceId)).toHaveLength(1))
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
    await addMember(person.organizationId, 'owner')
    glean.items = [document('a')]
    await run(person, 'manual')
    glean.items.push(document('b'))
    const { run: started } = await startRun(person, 'manual')
    glean.beforeRead = async () => {
      const [membership] = await db
        .select({ id: member.id })
        .from(member)
        .where(
          and(eq(member.userId, person.userId), eq(member.organizationId, person.organizationId))
        )
      const left = await removeUserFromOrganization({ ...person, memberId: membership.id })
      expect(left).toMatchObject({ success: true })
    }

    await workOnRun(started.id)

    expect((await runRow(started.id)).status).toBe('canceled')
    expect(await importOf(person)).toMatchObject({ keepImporting: false, nextRunAt: null })
    expect((await itemsOf(person)).b.status).toBe('found')
    await expect(startRun(person, 'manual')).rejects.toMatchObject({ code: 'not_found' })

    await db.insert(member).values({ id: generateId(), ...person, role: 'member' })
    expect(await ensureMemberWorkspace(person)).toBe('restored')
    glean.beforeRead = () => {}
    glean.reads = []
    await run(person, 'manual')
    expect(glean.reads).toEqual(['b'])
  })
})

describe('daily runs', () => {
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
      nextRunAt: ago(DAY_MS),
    }))
    await db.insert(gleanImport).values(imports)
    await db.insert(gleanImportRun).values(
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

  it('end with one shortly before Glean shuts off, and none after', async () => {
    const person = await addPerson({ shutoffIn: 10 * HOUR_MS })
    await run(person, 'manual')
    const { nextRunAt } = await importOf(person)
    expect(nextRunAt?.getTime()).toBeLessThan(Date.now() + 7 * HOUR_MS)

    await sweepLater(11)
    expect(dispatched).toEqual([])
  })

  it('end everyone’s sign-in at the shutoff date as it stands by then', async () => {
    const person = await addPerson()
    const soon = new Date(Date.now() + HOUR_MS)
    const later = new Date(Date.now() + DAY_MS)
    await saveSettings(person.organizationId, person.userId, { shutoffAt: soon })
    await saveSettings(person.organizationId, person.userId, { shutoffAt: later })
    const events = await outboxEvents(
      GLEAN_IMPORT_SHUTOFF_EVENT,
      'organizationId',
      person.organizationId
    )
    expect(events.map(({ availableAt }) => availableAt)).toEqual([soon, later])
    await db.update(outboxEvent).set({ availableAt: ago(1) })

    await deliver(events[0].id, GLEAN_IMPORT_SHUTOFF_EVENT)
    expect(glean.signedOut).toEqual([])

    await shutOffNow(person)
    await deliver(events[1].id, GLEAN_IMPORT_SHUTOFF_EVENT)
    expect(glean.signedOut).toEqual([person.organizationId])
  })

  it('wait while the organization is paused, or the person has turned them off', async () => {
    const [paused, off] = [await addPerson(), await addPerson()]
    for (const person of [paused, off]) await run(person, 'manual')
    await saveSettings(paused.organizationId, paused.userId, { paused: true })
    await changeSelection(off, { keepImporting: false })

    await sweepLater(48)

    expect(dispatched).toEqual([])
    await expect(startRun(off, 'scheduled'), 'turned off since it was found due').rejects.toThrow()
  })

  it('stop a run that is still going when Glean shuts off', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const { run: started } = await startRun(person, 'manual')
    await shutOffNow(person)

    await workOnRun(started.id)

    expect(await runRow(started.id)).toMatchObject({ status: 'failed', error: 'shut_off' })
    await expect(startRun(person, 'manual')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('write nothing once Glean has shut off, though it was read in time', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    const { run: started } = await startRun(person, 'manual')
    glean.beforeRead = async () => {
      await shutOffNow(person)
    }

    await workOnRun(started.id)

    expect(await runRow(started.id)).toMatchObject({ status: 'failed', error: 'shut_off' })
    expect(await filesIn(person.workspaceId)).toEqual([])
  })

  it('are brought forward when the shutoff date is, so nobody misses the last one', async () => {
    const person = await addPerson()
    await run(person, 'manual')
    await saveSettings(person.organizationId, person.userId, {
      shutoffAt: new Date(Date.now() + 10 * HOUR_MS),
    })

    await sweepLater(7)

    expect(dispatched).toHaveLength(1)
  })

  it('come back when the shutoff date is moved out', async () => {
    const person = await addPerson({ shutoffIn: 2 * HOUR_MS })
    await run(person, 'manual')
    expect((await importOf(person)).nextRunAt).toBeNull()

    await saveSettings(person.organizationId, person.userId, {
      shutoffAt: new Date(Date.now() + 10 * DAY_MS),
    })
    await sweepLater(1)

    expect(dispatched).toHaveLength(1)
  })
})

describe('a run whose worker is gone', () => {
  it('is picked up by the sweep, and one that has a worker is not', async () => {
    const [silent, busy, fresh] = [await addPerson(), await addPerson(), await addPerson()]
    const { run: lost } = await startRun(silent, 'manual')
    const { run: working } = await startRun(busy, 'manual')
    await startRun(fresh, 'manual')
    await abandon(lost.id)
    await db
      .update(gleanImportRun)
      .set({ status: 'running' })
      .where(eq(gleanImportRun.id, working.id))

    await sweepGleanImports()

    expect(dispatched).toEqual([lost.id])
  })
})

describe('the end of an import', () => {
  const shutOff = (person: GleanImportPerson, daysAgo: number) =>
    db
      .update(gleanImportSettings)
      .set({ shutoffAt: ago(daysAgo * DAY_MS) })
      .where(eq(gleanImportSettings.organizationId, person.organizationId))

  it('deletes a person’s records 90 days after the shutoff, and keeps their files', async () => {
    const [recent, over] = [await addPerson(), await addPerson()]
    glean.items = [document('a')]
    for (const person of [recent, over]) await run(person, 'manual')
    await shutOff(recent, 89)
    await shutOff(over, 91)

    await sweepGleanImports()

    expect(await importOf(recent)).toBeDefined()
    expect(await importOf(over)).toBeUndefined()
    expect(await filesIn(over.workspaceId)).toHaveLength(1)
    await expect(
      saveSettings(over.organizationId, over.userId, {
        shutoffAt: new Date(Date.now() + DAY_MS),
      })
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('can always reach a person’s records, which never exist without a shutoff date', async () => {
    const person = await addPerson({ settings: false })

    for (const trigger of ['preview', 'manual', 'retry', 'scheduled'] as const) {
      await expect(startRun(person, trigger)).rejects.toMatchObject({ code: 'conflict' })
    }
    await expect(remindMembers(person.organizationId, [person.userId])).rejects.toMatchObject({
      code: 'conflict',
    })
    await expect(changeSelection(person, { keepImporting: false })).rejects.toMatchObject({
      code: 'conflict',
    })
    await expect(
      saveSettings(person.organizationId, person.userId, { paused: true })
    ).rejects.toMatchObject({ code: 'validation' })

    expect(await importOf(person)).toBeUndefined()
  })
})

describe('a person whose organization withholds files', () => {
  it('gets neither files nor folders, and is told why', async () => {
    const person = await addPerson()
    glean.items = [document('a')]
    withheld.files = true
    try {
      await run(person, 'manual')
    } finally {
      withheld.files = false
    }

    expect((await itemsOf(person)).a).toMatchObject({ status: 'failed', reason: 'rejected' })
    expect((await importOf(person)).destinations).toEqual({})
  })
})

describe('a kind the organization does not have', () => {
  it('is neither listed nor imported', async () => {
    const person = await addPerson()
    wiring.kinds = [importWith(gleanFileWriter, { isAvailable: async () => false })]
    glean.items = [document('a')]

    expect((await run(person, 'manual')).status).toBe('completed')

    expect(glean.discoveries).toEqual([])
    expect(await itemsOf(person)).toEqual({})
  })
})

describe('reminding people', () => {
  it('reaches only members who have not imported, and not again for a few days', async () => {
    const person = await addPerson()
    const done = { ...person, userId: await addMember(person.organizationId) }
    const stranger = (await addPerson()).userId
    await addPersonalWorkspace(done)
    await run(done, 'manual')
    const everyone = [person.userId, done.userId, stranger, person.userId]

    expect(await remindMembers(person.organizationId, everyone)).toEqual({
      reminded: 1,
      skipped: 2,
      hasMore: false,
    })
    expect(await remindMembers(person.organizationId, everyone)).toEqual({
      reminded: 0,
      skipped: 3,
      hasMore: false,
    })
    const later = new Date(Date.now() + 4 * DAY_MS)
    expect(await remindMembers(person.organizationId, everyone, later)).toMatchObject({
      reminded: 1,
    })
  })

  it('does not send one that was owed when the organization was paused', async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'Sent' })
    const [paused, going] = [await addPerson(), await addPerson()]
    for (const { organizationId, userId } of [paused, going]) {
      await remindMembers(organizationId, [userId])
    }
    await saveSettings(paused.organizationId, paused.userId, { paused: true })

    for (const { organizationId } of [paused, going]) {
      const [owed] = await outboxEvents(GLEAN_IMPORT_NOTICE_EVENT, 'organizationId', organizationId)
      await deliver(owed.id, GLEAN_IMPORT_NOTICE_EVENT)
    }

    const [reached] = await db.select().from(user).where(eq(user.id, going.userId))
    expect(emailMailerMockFns.mockSendEmail.mock.calls.map(([email]) => email.to)).toEqual([
      reached.email,
    ])
  })

  it('finds everyone who has yet to import when nobody is named, a batch at a time', async () => {
    const person = await addPerson()
    const { organizationId } = person
    const done = { organizationId, userId: await addMember(organizationId) }
    await addPersonalWorkspace(done)
    await run(done, 'manual')
    const recent = await addMember(organizationId)
    await remindMembers(organizationId, [recent])
    const others = await Promise.all(Array.from({ length: 200 }, () => addMember(organizationId)))

    expect(await remindMembers(organizationId)).toEqual({
      reminded: 200,
      skipped: 1,
      hasMore: true,
    })
    expect(await remindMembers(organizationId)).toMatchObject({ reminded: 1, hasMore: false })
    expect(await remindMembers(organizationId)).toMatchObject({ reminded: 0, hasMore: false })

    const reminded = await db
      .select({ userId: gleanImport.userId })
      .from(gleanImport)
      .where(
        and(eq(gleanImport.organizationId, organizationId), isNotNull(gleanImport.lastRemindedAt))
      )
    expect(reminded.map(({ userId }) => userId).sort()).toEqual(
      [...others, recent, person.userId].sort()
    )
    const owed = await outboxEvents(GLEAN_IMPORT_NOTICE_EVENT, 'organizationId', organizationId)
    expect(owed).toHaveLength(202)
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

  it('waits while the organization is paused, when they could not import', async () => {
    const person = await addPerson()
    await saveSettings(person.organizationId, person.userId, { paused: true })

    await expect(remindMembers(person.organizationId, [person.userId])).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(await importOf(person)).toBeUndefined()
  })
})
