/**
 * The import's records against real PostgreSQL: what the database itself refuses, so that a second
 * run, a second worker or a later release cannot duplicate an item or turn a recorded meeting into
 * something no recorder made.
 */
import { db } from '@sim/db'
import { gleanImport, gleanImportItem, gleanImportRun, meeting } from '@sim/db/schema'
import { getPostgresConstraintName } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import {
  addMeeting,
  addMember,
  addOrganization,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import { stopRecording } from '@/lib/meetings/recording'

let organizationId: string
let owner: string
let colleague: string
let importId: string

const imported = {
  recorderDeviceId: null,
  sttModel: null,
  lastHeartbeatAt: null,
  importSource: 'glean' as const,
}

/** An imported meeting of the owner's, as the meeting import writes one. */
function importedMeeting(values: Partial<typeof meeting.$inferInsert> = {}, userId = owner) {
  return addMeeting(
    { userId, organizationId },
    { ...imported, importExternalId: generateId(), ...values }
  )
}

function meetingItem(values: Partial<typeof gleanImportItem.$inferInsert> = {}) {
  return item({ kind: 'meeting', section: 'meeting', ...values })
}

async function refusedBy(write: Promise<unknown>): Promise<string | undefined> {
  const error = await write.then(
    () => undefined,
    (reason: unknown) => reason
  )
  expect(error, 'the write went through').toBeDefined()
  return getPostgresConstraintName(error)
}

async function addImport(userId: string): Promise<string> {
  const id = generateId()
  await db.insert(gleanImport).values({ id, organizationId, userId })
  return id
}

function item(values: Partial<typeof gleanImportItem.$inferInsert> = {}) {
  return {
    id: generateId(),
    importId,
    kind: 'artifact',
    externalId: generateId(),
    section: 'artifact',
    ownedByCaller: true,
    title: 'Roadmap',
    selected: true,
    sortAt: new Date(),
    versionKey: 'v1',
    ...values,
  } satisfies typeof gleanImportItem.$inferInsert
}

beforeAll(async () => {
  organizationId = await addOrganization()
  owner = await addMember(organizationId)
  colleague = await addMember(organizationId)
  importId = await addImport(owner)
})

afterAll(removeFixtures)

describe('a meeting is recorded or imported, never between', () => {
  it.each(['recorderDeviceId', 'sttModel', 'lastHeartbeatAt'] as const)(
    'refuses a recorded meeting without its %s',
    async (column) => {
      const write = addMeeting({ userId: owner, organizationId }, { [column]: null })

      expect(await refusedBy(write)).toBe('meeting_origin_check')
    }
  )

  it('refuses an imported meeting that claims a recorder', async () => {
    const write = importedMeeting({ recorderDeviceId: 'mac-1' })

    expect(await refusedBy(write)).toBe('meeting_origin_check')
  })

  it.each(['recording', 'paused', 'processing', 'failed'] as const)(
    'refuses an imported meeting that is %s, which a watchdog or the summary job would pick up',
    async (status) => {
      const write = importedMeeting({ status })

      expect(await refusedBy(write)).toBe('meeting_origin_check')
    }
  )

  it.each([
    ['closed by someone', { endedBy: 'owner' as const }],
    ['waiting for a summary', { summaryRequestId: 'request-1' }],
    ['with time recorded', { recordedMs: 1 }],
    ['with time billed', { billedMs: 1 }],
    ['with a speech model', { sttModel: 'test' }],
    ['with a heartbeat', { lastHeartbeatAt: new Date() }],
  ])('refuses an imported meeting %s, which only a recording has', async (_, values) => {
    const write = importedMeeting({ ...values })

    expect(await refusedBy(write)).toBe('meeting_origin_check')
  })

  it('is not a recording to the recorder, so a stray Stop cannot touch an imported meeting', async () => {
    const meetingId = await importedMeeting()

    const stop = stopRecording({ userId: owner, organizationId }, { meetingId, capture: 1 })

    await expect(stop).rejects.toBeInstanceOf(MeetingNotFoundError)
  })

  it('refuses an import source without the ID it was imported under', async () => {
    const write = addMeeting({ userId: owner, organizationId }, imported)

    expect(await refusedBy(write)).toBe('meeting_import_identity_check')
  })

  it('refuses a source nothing imports from', async () => {
    const id = await importedMeeting()

    const write = db
      .update(meeting)
      .set({ importSource: sql`'elsewhere'` })
      .where(eq(meeting.id, id))

    expect(await refusedBy(write)).toBe('meeting_import_source_check')
  })

  it('imports a meeting once per person, even while it waits in Recently deleted', async () => {
    const importExternalId = generateId()
    const again = () =>
      addMeeting({ userId: owner, organizationId }, { ...imported, importExternalId })
    const first = await again()
    await db.update(meeting).set({ deletedAt: new Date() }).where(eq(meeting.id, first))

    expect(await refusedBy(again())).toBe('meeting_import_identity_unique')
    await expect(
      addMeeting({ userId: colleague, organizationId }, { ...imported, importExternalId })
    ).resolves.toBeTypeOf('string')
  })
})

describe('one run per person at a time', () => {
  it('refuses a second unfinished run, and takes one once the first has ended', async () => {
    const mine = await addImport(colleague)
    const start = () =>
      db.insert(gleanImportRun).values({ id: generateId(), importId: mine, trigger: 'manual' })
    await start()

    expect(await refusedBy(start())).toBe('glean_import_run_one_unfinished_idx')

    await db
      .update(gleanImportRun)
      .set({ status: 'completed' })
      .where(eq(gleanImportRun.importId, mine))
    await expect(start()).resolves.toBeDefined()
  })
})

describe('one record per Glean item', () => {
  it('refuses the same item twice', async () => {
    const first = item()
    await db.insert(gleanImportItem).values(first)

    const write = db.insert(gleanImportItem).values(item({ externalId: first.externalId }))

    expect(await refusedBy(write)).toBe('glean_import_item_identity_unique')
  })

  it.each([
    ['summary', 'summaryExternalId', 'notesExternalId', 'glean_import_item_summary_unique'],
    ['notes', 'notesExternalId', 'summaryExternalId', 'glean_import_item_notes_unique'],
  ] as const)(
    'refuses a second meeting made of the %s another meeting already has',
    async (_, shared, other, constraint) => {
      const sharedId = generateId()
      const otherId = generateId()
      await db
        .insert(gleanImportItem)
        .values(meetingItem({ externalId: otherId, [other]: otherId, [shared]: sharedId }))

      const write = db
        .insert(gleanImportItem)
        .values(meetingItem({ externalId: sharedId, [shared]: sharedId }))

      expect(await refusedBy(write)).toBe(constraint)
    }
  )

  it.each([
    ['a meeting with no part', { kind: 'meeting', section: 'meeting' }],
    [
      'a meeting whose ID is neither of its parts',
      { kind: 'meeting', section: 'meeting', summaryExternalId: 'summary-1' },
    ],
    [
      'a meeting whose summary and notes are the same Glean item',
      {
        kind: 'meeting',
        section: 'meeting',
        externalId: 'part-1',
        summaryExternalId: 'part-1',
        notesExternalId: 'part-1',
      },
    ],
    ['a document that claims a meeting part', { notesExternalId: 'notes-1' }],
  ])('refuses %s, which no listing could find again', async (_, values) => {
    const write = db.insert(gleanImportItem).values(item(values))

    expect(await refusedBy(write)).toBe('glean_import_item_parts_check')
  })

  it.each([
    ["someone else's document listed with the person's own", { ownedByCaller: false }],
    ["the person's own document listed as shared", { section: 'shared_artifact' }],
    ['a go link listed as shared', { kind: 'go_link', section: 'shared_artifact' }],
  ])('refuses %s', async (_, values) => {
    const write = db.insert(gleanImportItem).values(item(values))

    expect(await refusedBy(write)).toBe('glean_import_item_section_check')
  })

  it.each([
    [
      'an imported item that names no Sim object',
      { status: 'imported' as const },
      'glean_import_item_object_check',
    ],
    [
      'a Sim object with no revision to tell a later edit by',
      { simObjectType: 'workspace_file' as const, simObjectId: 'wf_1' },
      'glean_import_item_object_check',
    ],
    [
      'a conflict copy with no revision to tell a later edit by',
      { conflictObjectId: 'wf_2' },
      'glean_import_item_conflict_check',
    ],
  ])('refuses %s', async (_, values, constraint) => {
    const write = db.insert(gleanImportItem).values(item(values))

    expect(await refusedBy(write)).toBe(constraint)
  })
})

describe('what a run still has to do', () => {
  const settle = (id: string, values: Partial<typeof gleanImportItem.$inferInsert>) =>
    db.update(gleanImportItem).set(values).where(eq(gleanImportItem.id, id))

  async function pendingOf(id: string): Promise<boolean | null> {
    const [row] = await db
      .select({ pending: gleanImportItem.pending })
      .from(gleanImportItem)
      .where(eq(gleanImportItem.id, id))
    return row.pending
  }

  it('is a ticked item until its listed version is dealt with, and again when Glean changes it', async () => {
    const row = item()
    await db.insert(gleanImportItem).values(row)
    expect(await pendingOf(row.id)).toBe(true)

    await settle(row.id, { handledVersionKey: 'v1' })
    expect(await pendingOf(row.id)).toBe(false)

    await settle(row.id, { versionKey: 'v2' })
    expect(await pendingOf(row.id)).toBe(true)
  })

  it.each([
    ['an item the person left out', { selected: false }],
    ['an item deleted in Sim', { status: 'deleted_in_sim' as const }],
    ['an item Glean no longer lists', { goneAt: new Date() }],
  ])('is never %s, whatever changes in Glean', async (_, values) => {
    const row = item(values)
    await db.insert(gleanImportItem).values(row)

    await settle(row.id, { versionKey: 'v9' })

    expect(await pendingOf(row.id)).toBe(false)
  })
})

describe('what outlives what', () => {
  it('keeps the record of an imported meeting after the meeting is purged, so it is not imported again', async () => {
    const importExternalId = generateId()
    const meetingId = await addMeeting(
      { userId: owner, organizationId },
      { ...imported, importExternalId }
    )
    const row = item({
      kind: 'meeting',
      section: 'meeting',
      externalId: importExternalId,
      summaryExternalId: importExternalId,
      status: 'imported',
      simObjectType: 'meeting',
      simObjectId: meetingId,
      simRevision: '1',
    })
    await db.insert(gleanImportItem).values(row)

    await db.delete(meeting).where(eq(meeting.id, meetingId))

    expect(await db.$count(gleanImportItem, eq(gleanImportItem.id, row.id))).toBe(1)
  })

  it("removes a person's runs and items with their import, which is how the report is deleted", async () => {
    const mine = await addImport(await addMember(organizationId))
    await db.insert(gleanImportRun).values({ id: generateId(), importId: mine, trigger: 'preview' })
    await db.insert(gleanImportItem).values(item({ importId: mine }))

    await db.delete(gleanImport).where(eq(gleanImport.id, mine))

    expect(await db.$count(gleanImportRun, eq(gleanImportRun.importId, mine))).toBe(0)
    expect(await db.$count(gleanImportItem, eq(gleanImportItem.importId, mine))).toBe(0)
  })
})
