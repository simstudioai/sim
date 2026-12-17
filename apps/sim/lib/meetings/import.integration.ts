/**
 * Importing past meetings against real PostgreSQL, recorded the way an import records them: that a
 * meeting comes over once, that no later run writes over what its owner did with it, and that
 * nothing made for recorded meetings mistakes an imported one for one of those.
 */
import { db } from '@sim/db'
import {
  type ImportSource,
  meeting,
  meetingAttendee,
  meetingNote,
  meetingSummary,
  organization,
  outboxEvent,
  settings,
  sourceImport,
  sourceImportItem,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getMeetingContract } from '@/lib/api/contracts/meetings'
import { presentMeeting } from '@/lib/api/server/meeting-routes'
import type { DbTransaction } from '@/lib/db/types'
import { ledgerUpdateFor } from '@/lib/glean/import/writer'
import type { GleanMeetingItem } from '@/lib/glean/types'
import { shareMeeting, unshareMeeting } from '@/lib/meetings/application/shares'
import { openMeetingSpeechSession } from '@/lib/meetings/application/speech'
import { retryMeetingSummary } from '@/lib/meetings/application/summary'
import {
  appendMeetingLines,
  deleteMeeting,
  getMeeting,
  recordMeetingHeartbeat,
  renameMeeting,
  restoreMeeting,
  resumeMeeting,
  startMeeting,
  stopMeeting,
} from '@/lib/meetings/application/use-cases'
import { cleanUpMeetings } from '@/lib/meetings/cleanup'
import {
  addMeeting,
  addMember,
  addOrganization,
  ago,
  as,
  HOUR_MS,
  meetingRow,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import { meetingWriter } from '@/lib/meetings/import'
import { readMeetingReference } from '@/lib/meetings/live-reference'
import { removeMemberMeetings } from '@/lib/meetings/membership'
import { endAbandonedRecordings } from '@/lib/meetings/recording'
import { failAbandonedSummaries } from '@/lib/meetings/summary/store'
import { searchLiveKnowledge } from '@/lib/sim-search/live/application'

vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
})
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
/** With a second source, made up, to import the same IDs from. */
vi.mock('@sim/db/constants', async (importOriginal) => {
  const constants = await importOriginal<typeof import('@sim/db/constants')>()
  return { ...constants, IMPORT_SOURCES: [...constants.IMPORT_SOURCES, 'made_up'] }
})

/** A source the types do not know, as a value from anywhere but the code could be. */
const sourceNamed = (name: string) => name as ImportSource

const STARTED = new Date('2026-03-04T17:00:00.000Z')
const ENDED = new Date('2026-03-04T17:30:00.000Z')
const CREATED = new Date('2026-03-04T17:31:00.000Z')
const UPDATED = new Date('2026-03-05T09:00:00.000Z')
const SUMMARY = 'The halyard launch moves to May.\n\n### Risks\n\n- The budget is open'
const NOTES = 'Ask Priya about severance'

let organizationId: string
let owner: string
let colleague: string
let importId: string

type Parts = { summary?: string; notes?: string }

/** A meeting as the Glean connector reads it. Its parts keep their IDs from one read to the next. */
function glean(
  key: string,
  { summary, notes }: Parts,
  values: Partial<Omit<GleanMeetingItem, 'kind' | 'parts'>> = {}
): GleanMeetingItem {
  const part = (name: string, markdown: string) => ({
    externalId: `${key}-${name}`,
    versionKey: generateId(),
    markdown,
  })
  const parts = {
    ...(summary === undefined ? {} : { summary: part('summary', summary) }),
    ...(notes === undefined ? {} : { notes: part('notes', notes) }),
  } as GleanMeetingItem['parts']
  return {
    kind: 'meeting',
    externalId: `${key}-${summary === undefined ? 'notes' : 'summary'}`,
    versionKey: generateId(),
    title: 'Launch review',
    ownedByCaller: true,
    startedAt: STARTED,
    endedAt: ENDED,
    createdAt: CREATED,
    updatedAt: UPDATED,
    attendees: [],
    parts,
    ...values,
  }
}

/** The import's record of a meeting it has listed and not yet written. */
async function listed(item: GleanMeetingItem, listedBy = importId): Promise<string> {
  const id = generateId()
  await db.insert(sourceImportItem).values({
    id,
    importId: listedBy,
    kind: 'meeting',
    section: 'meeting',
    externalId: item.externalId,
    summaryExternalId: item.parts.summary?.externalId,
    notesExternalId: item.parts.notes?.externalId,
    ownedByCaller: item.ownedByCaller,
    title: 'Listed in Glean',
    selected: true,
    sortAt: new Date(),
    versionKey: 'listed',
  })
  return id
}

async function recordOf(id: string) {
  const [row] = await db.select().from(sourceImportItem).where(eq(sourceImportItem.id, id))
  return row
}

/** Writes one listed meeting as a run does: its record locked first, both in one transaction. */
function importOnce(
  recordId: string,
  item: GleanMeetingItem,
  after: (tx: DbTransaction) => Promise<void> = async () => {},
  source: ImportSource = 'glean'
) {
  return db.transaction(async (tx) => {
    const [record] = await tx
      .select()
      .from(sourceImportItem)
      .where(eq(sourceImportItem.id, recordId))
      .for('update')
    const { simObjectType: type, simObjectId: id, simRevision: revision } = record
    const result = await meetingWriter(source).write(tx, {
      person: { organizationId, userId: owner },
      ledgerItemId: recordId,
      item: { ...item, externalId: record.externalId },
      prior:
        type && id && revision
          ? { object: { type, id, revision }, conflictCopy: null, extraObjects: [] }
          : null,
      destinations: {},
      staged: undefined,
    })
    const update = ledgerUpdateFor(result, {
      versionKey: item.versionKey,
      runId: 'run-1',
      now: new Date(),
      status: record.status,
    })
    await tx.update(sourceImportItem).set(update).where(eq(sourceImportItem.id, recordId))
    await after(tx)
    return result
  })
}

/** A meeting listed and imported, and how to import it again as Glean holds it later. */
async function imported(parts: Parts = { summary: SUMMARY, notes: NOTES }, values = {}) {
  const key = generateId()
  const first = glean(key, parts, values)
  const recordId = await listed(first)
  const result = await importOnce(recordId, first)
  if (result.outcome !== 'created') throw new Error(`The meeting was ${result.outcome}`)
  return {
    id: result.object.id,
    key,
    recordId,
    again: async (next: Parts, changes: Partial<GleanMeetingItem> = {}) =>
      (await importOnce(recordId, glean(key, next, { ...values, ...changes }))).outcome,
  }
}

/** The meeting as its page receives it, checked against what the page is promised. */
async function page(meetingId: string, userId = owner) {
  const found = await getMeeting.execute({
    principal: as(userId),
    input: { organizationId, meetingId },
  })
  return getMeetingContract.response.schema.parse(presentMeeting(found)).meeting
}

const rename = (meetingId: string, title: string) =>
  renameMeeting.execute({
    principal: as(owner),
    input: { organizationId, meetingId, title },
  })
const remove = (meetingId: string) =>
  deleteMeeting.execute({ principal: as(owner), input: { organizationId, meetingId } })
const restore = (meetingId: string) =>
  restoreMeeting.execute({ principal: as(owner), input: { organizationId, meetingId } })
const share = (meetingId: string) =>
  shareMeeting.execute({
    principal: as(owner),
    input: { organizationId, meetingId, userIds: [colleague] },
  })
const find = async (query: string, userId = owner) =>
  (
    await searchLiveKnowledge.execute({
      principal: as(userId),
      input: {
        organizationId,
        query,
        topK: 20,
        ...(query ? {} : { filters: { sortBy: 'newest' } }),
      },
    })
  ).results
/** What an Ask chat about the meeting is given to read. */
const reference = async (meetingId: string, userId = owner) =>
  (await readMeetingReference({ userId, organizationId }, meetingId))?.join('\n\n') ?? null

const meetingsOf = (userId: string) => db.$count(meeting, eq(meeting.ownerUserId, userId))

beforeEach(async () => {
  organizationId = await addOrganization()
  owner = await addMember(organizationId)
  colleague = await addMember(organizationId)
  importId = generateId()
  await db
    .insert(sourceImport)
    .values({ id: importId, organizationId, userId: owner, source: 'glean' })
})
afterAll(removeFixtures)

describe('a past meeting comes over', () => {
  it('whole, on its own date, and only to its owner', async () => {
    await db.insert(settings).values({ id: generateId(), userId: owner, timezone: 'Asia/Tokyo' })
    const { id, recordId } = await imported()

    expect(await page(id)).toMatchObject({
      title: 'Launch review',
      status: 'ready',
      startedAt: STARTED.toISOString(),
      endedAt: ENDED.toISOString(),
      timeZone: 'Asia/Tokyo',
      summary: {
        gist: 'The halyard launch moves to May.',
        body: '### Risks\n\n- The budget is open',
      },
      importSource: 'glean',
      notes: NOTES,
      transcriptUnavailable: 'imported',
      recorder: null,
    })
    /** A year of meetings imported today did not all change today. */
    expect((await meetingRow(id)).updatedAt).toEqual(UPDATED)
    await expect(page(id, colleague)).rejects.toMatchObject({ code: 'not_found' })
    expect(await recordOf(recordId)).toMatchObject({ status: 'imported', simObjectId: id })
  })

  it.each([
    ['its created time', { startedAt: undefined }, CREATED],
    ['its updated time', { startedAt: undefined, createdAt: undefined }, UPDATED],
  ])(
    'on %s when Glean has no meeting time, with no length made up for it',
    async (_, values, startedAt) => {
      const { id } = await imported({ notes: NOTES }, values)

      expect(await meetingRow(id)).toMatchObject({ startedAt, endedAt: null })
    }
  )

  it('on the first date either part has, when the meeting itself has none', async () => {
    const item = glean(
      generateId(),
      { summary: SUMMARY, notes: NOTES },
      { startedAt: undefined, createdAt: undefined, updatedAt: undefined }
    )
    if (item.parts.summary) item.parts.summary.updatedAt = UPDATED
    if (item.parts.notes) item.parts.notes.updatedAt = CREATED
    const recordId = await listed(item)

    await importOnce(recordId, item)

    const { simObjectId } = await recordOf(recordId)
    expect((await meetingRow(simObjectId ?? '')).startedAt).toEqual(CREATED)
  })

  it('without an end that comes before its start, which the database refuses', async () => {
    const { id } = await imported({ notes: NOTES }, { endedAt: new Date(0) })

    expect((await meetingRow(id)).endedAt).toBeNull()
  })

  it('with text PostgreSQL would refuse made fit, and nothing else of it changed', async () => {
    const { id, again } = await imported(
      { summary: 'before\u0000after \ud83d' },
      { title: 'A\u0000B' }
    )

    expect(await page(id)).toMatchObject({
      title: 'AB',
      summary: { gist: 'beforeafter \ufffd', body: '' },
    })
    /** Hashed as it is stored, or the meeting would pass for edited and never update again. */
    expect(await again({ summary: 'It moves to June.' })).toBe('updated')
  })

  it('with the people Glean has an email for, once each', async () => {
    const { id, again } = await imported(undefined, {
      attendees: [
        { email: 'Priya@Example.test', name: 'Priya' },
        { email: 'priya@example.test' },
        { name: 'No email' },
        { email: 'not an email' },
      ],
    })
    const emails = async () =>
      (
        await db
          .select({ email: meetingAttendee.email })
          .from(meetingAttendee)
          .where(eq(meetingAttendee.meetingId, id))
      ).map(({ email }) => email)
    expect(await emails()).toEqual(['priya@example.test'])

    expect(await again({ summary: SUMMARY }, { attendees: [{ email: 'sam@example.test' }] })).toBe(
      'updated'
    )
    expect((await emails()).sort()).toEqual(['priya@example.test', 'sam@example.test'])
  })

  it.each([
    ['a heading first', '## Overview\n\nWe met.'],
    ['a list straight after its first line', 'Decisions:\n- Ship it'],
    ['an underlined heading', 'Overview\n---\n\nWe met.'],
    ['a heading underlined with one dash', 'Overview\n-\n\nWe met.'],
    ['a heading underlined with one equals sign', 'Overview\n=\n\nWe met.'],
    ['a numbered list straight after its first line', 'Decisions:\n1. Ship it'],
    ['a link defined further down', 'See [the plan].\n\n[the plan]: https://example.test/plan'],
    ['a name with underscores', 'Use customer__name__id.\n\nWe met.'],
    ['asterisks that are not bold', 'Use foo**-**bar.\n\nWe met.'],
    ['a table', 'Owner | Task\n--- | ---\nPriya | Ship'],
    ['lines broken on purpose', 'Owner: Priya  \nDue: Friday\n\nWe met.'],
    ['an indented first line', '    npm run build\n\nWe met.'],
    ['a first line indented with a tab', '  \tnpm run build\n\nWe met.'],
    /** Also slow enough to time out if what reads it backtracks over the spaces. */
    ['one very long paragraph, mostly spaces', `a${' '.repeat(290_000)}b`],
  ])('with a summary kept whole when it has %s', async (_, summary) => {
    const { id } = await imported({ summary })

    expect((await page(id)).summary).toEqual({ gist: '', body: summary })
  })

  it('with a first paragraph that reads as plain text in a list, and the rest as it was', async () => {
    const { id } = await imported({
      summary: '**Launch** moves\nto (**early May**).\r\n\r\n  - Risks\n  - Budget\n',
      notes: '\n  - Nested\n  - Notes',
    })

    expect(await page(id)).toMatchObject({
      summary: { gist: 'Launch moves to (early May).', body: '  - Risks\n  - Budget' },
      notes: '  - Nested\n  - Notes',
    })
  })

  it('with a title as long as Sim allows, in UTC when the person has no time zone', async () => {
    const { id } = await imported(undefined, { title: 'x'.repeat(400) })

    expect(await page(id)).toMatchObject({ title: 'x'.repeat(300), timeZone: 'UTC' })
  })

  it.each([
    ['has no date', { notes: NOTES }, 'missing_date'],
    ['is blank', { summary: ' \n', notes: '' }, 'unexpected_shape'],
    ['is more than can be searched', { notes: 'x-y '.repeat(80_000) }, 'too_large'],
  ])('or fails by name when it %s, leaving nothing behind', async (_, parts, reason) => {
    const undated = { startedAt: undefined, createdAt: undefined, updatedAt: undefined }
    const item = glean(generateId(), parts, undated)
    const recordId = await listed(item)

    expect(await importOnce(recordId, item)).toMatchObject({ outcome: 'failed', reason })
    expect(await meetingsOf(owner)).toBe(0)
  })

  it('when it is as wordy as its size allows, which PostgreSQL still indexes', async () => {
    const words = Array.from({ length: 40_000 }, (_, i) => `x-${i.toString(36)}-y${i.toString(36)}`)
    const notes = words.join(' ').slice(0, 299_000)

    const { id } = await imported({ notes })

    expect((await page(id)).notes).toBe(notes.trim())
  })

  it("unless it is someone else's", async () => {
    const item = glean(generateId(), { summary: SUMMARY }, { ownedByCaller: false })
    const recordId = await listed(item)

    expect(await importOnce(recordId, item)).toEqual({ outcome: 'skipped', reason: 'not_owned' })
    expect(await meetingsOf(owner)).toBe(0)
  })

  it('never for someone who has left the organization', async () => {
    const item = glean(generateId(), { summary: SUMMARY })
    const recordId = await listed(item)
    await db.execute(sql`DELETE FROM member WHERE user_id = ${owner}`)

    await expect(importOnce(recordId, item)).rejects.toMatchObject({ code: 'not_found' })
    expect(await meetingsOf(owner)).toBe(0)
  })

  it('with its record or not at all', async () => {
    const item = glean(generateId(), { summary: SUMMARY })
    const recordId = await listed(item)

    const crashed = importOnce(recordId, item, async () => {
      throw new Error('crashed')
    })

    await expect(crashed).rejects.toThrow('crashed')
    expect(await meetingsOf(owner)).toBe(0)
    expect((await importOnce(recordId, item)).outcome).toBe('created')
  })

  it('once, even when the record of its import is gone and Glean lists it by its other part', async () => {
    const { id, key, recordId } = await imported({ notes: NOTES })
    const parts = { summary: SUMMARY, notes: NOTES }
    await db.delete(sourceImportItem).where(eq(sourceImportItem.id, recordId))
    const skipped = { outcome: 'skipped', reason: 'already_in_sim' }

    expect(await importOnce(await listed(glean(key, parts)), glean(key, parts))).toEqual(skipped)
    await db.delete(sourceImportItem).where(eq(sourceImportItem.importId, importId))
    await remove(id)
    expect(await importOnce(await listed(glean(key, parts)), glean(key, parts))).toEqual(skipped)
    expect(await meetingsOf(owner)).toBe(1)
  })

  it('as its own meeting when another source gives one the same ID, and stays its own', async () => {
    const source = sourceNamed('made_up')
    const otherImport = generateId()
    await db.insert(sourceImport).values({ id: otherImport, organizationId, userId: owner, source })
    const first = await imported({ summary: SUMMARY })
    const item = glean(first.key, { summary: 'From elsewhere.' })
    const recordId = await listed(item, otherImport)
    const result = await importOnce(recordId, item, undefined, source)
    if (result.outcome !== 'created') throw new Error(`The meeting was ${result.outcome}`)
    const { id } = result.object

    expect(id).not.toBe(first.id)
    expect(await meetingRow(id)).toMatchObject({
      importSource: source,
      importExternalId: item.externalId,
    })
    const revised = glean(first.key, { summary: 'It moved.' })
    expect(await importOnce(recordId, revised, undefined, source)).toMatchObject({
      outcome: 'updated',
      object: { id },
    })
    expect((await page(first.id)).summary).toMatchObject({
      gist: 'The halyard launch moves to May.',
    })
    expect(await first.again({ summary: SUMMARY })).toBe('unchanged')
    expect(await meetingsOf(owner)).toBe(2)
  })

  it('never from a source Sim has no name for, which the database would take', async () => {
    const item = glean(generateId(), { summary: SUMMARY })
    const recordId = await listed(item)

    await expect(importOnce(recordId, item, undefined, sourceNamed('unknown'))).rejects.toThrow(
      'Meetings are not imported from this source'
    )
    expect(await meetingsOf(owner)).toBe(0)
  })

  it('with both texts when Glean keeps them under the ID of the notes', async () => {
    const key = generateId()
    const one = glean(key, { notes: NOTES })
    const recordId = await listed(one)
    const item = glean(key, { summary: SUMMARY, notes: NOTES })
    const notesId = one.externalId
    if (!item.parts.summary) throw new Error('The meeting has no summary')
    item.parts.summary.externalId = notesId
    const result = await importOnce(recordId, item)
    if (result.outcome !== 'created') throw new Error(`The meeting was ${result.outcome}`)

    expect(await page(result.object.id)).toMatchObject({
      summary: { gist: 'The halyard launch moves to May.' },
      notes: NOTES,
    })
    expect(await recordOf(recordId)).toMatchObject({
      summaryExternalId: null,
      notesExternalId: notesId,
    })
    expect((await importOnce(recordId, item)).outcome).toBe('unchanged')
    item.parts.summary.markdown = 'It moves to June.'
    expect((await importOnce(recordId, item)).outcome).toBe('updated')
    expect(await page(result.object.id)).toMatchObject({
      summary: { gist: 'It moves to June.' },
      notes: NOTES,
    })
  })
})

describe('a later run', () => {
  it('writes what changed in Glean to the same meeting, and nothing when nothing did', async () => {
    const { id, again } = await imported()

    expect(await again({ summary: SUMMARY, notes: NOTES })).toBe('unchanged')
    const revised = { summary: 'It moves to June.', notes: NOTES }
    expect(await again(revised, { title: 'Launch review, part 2' })).toBe('updated')
    expect(await page(id)).toMatchObject({
      title: 'Launch review, part 2',
      summary: { gist: 'It moves to June.', body: '' },
      notes: NOTES,
    })
    expect(await again(revised, { title: 'Launch review, part 2' })).toBe('unchanged')
    expect(await again({ ...revised, notes: 'Priya said no' })).toBe('updated')
    expect((await page(id)).notes).toBe('Priya said no')
    expect(await meetingsOf(owner)).toBe(1)
  })

  it('adds a part that came later, and keeps one Glean no longer lists', async () => {
    const { id, again } = await imported({ notes: NOTES })

    expect(await again({ summary: SUMMARY, notes: NOTES })).toBe('updated')
    expect(await again({ summary: SUMMARY })).toBe('unchanged')
    expect(await again({ summary: 'It moves to June.', notes: ' ' })).toBe('updated')

    expect(await page(id)).toMatchObject({
      summary: { gist: 'It moves to June.' },
      notes: NOTES,
    })
    expect(await meetingsOf(owner)).toBe(1)
  })

  it('leaves a stand-in date where it is, and takes the real one once Glean has it', async () => {
    const undated = { startedAt: undefined, endedAt: undefined, createdAt: undefined }
    const { id, again } = await imported({ notes: NOTES }, undated)

    const later = { updatedAt: new Date('2026-06-01T00:00:00.000Z') }
    expect(await again({ notes: 'Priya said no' }, later)).toBe('updated')
    expect((await meetingRow(id)).startedAt).toEqual(UPDATED)
    const real = { startedAt: STARTED, endedAt: ENDED }
    expect(await again({ notes: 'Priya said no' }, real)).toBe('updated')
    expect(await meetingRow(id)).toMatchObject(real)
  })

  it.each([
    ['renamed it', (id: string) => rename(id, 'My launch')],
    [
      'saved its summary, even as it was',
      (id: string) =>
        db
          .update(meetingSummary)
          .set({ editedByOwnerAt: new Date() })
          .where(eq(meetingSummary.meetingId, id)),
    ],
    [
      'edited their notes',
      (id: string) =>
        db
          .update(meetingNote)
          .set({ content: 'Mine', version: 2 })
          .where(eq(meetingNote.meetingId, id)),
    ],
  ])('leaves a meeting exactly as its owner made it once they %s', async (_, edit) => {
    const { id, recordId, again } = await imported()
    await edit(id)
    const before = await page(id)

    const changed = { summary: 'Changed in Glean.', notes: 'Changed in Glean' }
    expect(await again(changed, { title: 'Changed in Glean' })).toBe('kept_sim_edit')
    /** The edit is not taken for the import's own write by the run after, either. */
    expect(await again({ summary: 'Changed again.', notes: NOTES })).toBe('kept_sim_edit')

    expect(await page(id)).toEqual(before)
    expect(await recordOf(recordId)).toMatchObject({ status: 'imported', reason: 'edited_in_sim' })
  })

  it.each([
    [
      'the meeting',
      (tx: DbTransaction, id: string) =>
        tx.update(meeting).set({ title: 'Mine' }).where(eq(meeting.id, id)),
    ],
    [
      'only its summary',
      (tx: DbTransaction, id: string) =>
        tx
          .update(meetingSummary)
          .set({ body: 'Mine', version: 2 })
          .where(eq(meetingSummary.meetingId, id)),
    ],
    [
      'only its notes',
      (tx: DbTransaction, id: string) =>
        tx
          .update(meetingNote)
          .set({ content: 'Mine', version: 2 })
          .where(eq(meetingNote.meetingId, id)),
    ],
    [
      'its first notes',
      (tx: DbTransaction, id: string) =>
        tx.insert(meetingNote).values({ meetingId: id, content: 'Mine' }),
      { summary: SUMMARY },
    ],
  ])('waits for an edit of %s already under way, and then leaves it', async (_, edit, parts?) => {
    const { id, again } = await imported(parts)
    const [edited, finish] = [createDeferred<void>(), createDeferred<void>()]
    const editing = db.transaction(async (tx) => {
      await edit(tx, id)
      edited.resolve()
      await finish.promise
    })
    await edited.promise

    const run = again({ summary: 'Changed in Glean.', notes: 'Changed in Glean' })
    try {
      await vi.waitFor(
        async () => {
          const [{ waiting }] = await db.execute<{ waiting: number }>(
            sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`
          )
          expect(waiting).toBeGreaterThan(0)
        },
        { timeout: 3_000 }
      )
    } finally {
      finish.resolve()
      await editing
    }

    expect(await run).toBe('kept_sim_edit')
  })

  it.each([
    ['notes', { summary: SUMMARY }, { notes: NOTES }],
    ['summary', { notes: NOTES }, { summary: SUMMARY }],
  ] as const)(
    'adds %s that came after its owner renamed it, and keeps the name for good',
    async (part, first, late) => {
      const { id, recordId, again } = await imported(first)
      await rename(id, 'My launch')

      expect(await again({ ...first, ...late })).toBe('updated')

      const added = await page(id)
      expect(added).toMatchObject({
        title: 'My launch',
        summary: { gist: 'The halyard launch moves to May.' },
        notes: NOTES,
      })
      /** Nothing of Glean's was held back, so there is nothing to report. */
      expect((await recordOf(recordId)).reason).toBeNull()

      /** The next run neither writes it again nor takes the name for the import's own. */
      expect(await again({ ...first, ...late })).toBe('unchanged')
      expect(await page(id)).toEqual(added)
      const table = part === 'notes' ? meetingNote : meetingSummary
      const [row] = await db
        .select({ version: table.version })
        .from(table)
        .where(eq(table.meetingId, id))
      expect(row.version).toBe(1)

      /** From here on it is Sim's, like the rest of the meeting. */
      const changed = { ...first, ...late, [part]: 'Changed in Glean' }
      expect(await again(changed)).toBe('kept_sim_edit')
      expect(await page(id)).toEqual(added)
      expect((await recordOf(recordId)).reason).toBe('edited_in_sim')
    }
  )

  it('adds a late part and still reports the other change it held back', async () => {
    const { id, recordId, again } = await imported({ notes: NOTES })
    await rename(id, 'My launch')
    const link = 'See https://example.glean.com/doc'

    expect(await again({ summary: link, notes: 'Changed in Glean' })).toBe('kept_sim_edit')

    expect(await page(id)).toMatchObject({
      title: 'My launch',
      summary: { body: link },
      notes: NOTES,
    })
    expect(await recordOf(recordId)).toMatchObject({
      status: 'imported',
      reason: 'edited_in_sim',
      notes: ['glean_links'],
    })
    /** Removed after it was added late, it is still a part the import once wrote. */
    await db.delete(meetingSummary).where(eq(meetingSummary.meetingId, id))
    expect(await again({ summary: 'Changed again', notes: NOTES })).toBe('kept_sim_edit')
    expect((await page(id)).summary).toBeNull()
  })

  it('still says a meeting links to Glean once a part without a link is added', async () => {
    const link = 'See https://example.glean.com/doc'
    const { id, recordId, again } = await imported({ notes: link })
    await rename(id, 'My launch')

    expect(await again({ summary: SUMMARY, notes: link })).toBe('updated')
    expect((await recordOf(recordId)).notes).toEqual(['glean_links'])
  })

  it.each([
    ['a summary', meetingSummary, { summary: SUMMARY }, { summary: false, notes: true }],
    ['notes', meetingNote, { notes: NOTES }, { summary: true, notes: false }],
  ] as const)(
    'never brings back %s its owner removed, even as it adds the other part',
    async (_, table, first, left) => {
      const { id, again } = await imported(first)
      await db.delete(table).where(eq(table.meetingId, id))
      const both = { summary: 'Changed in Glean.', notes: 'Changed in Glean' }

      await again(both)
      await again({ summary: 'Changed again.', notes: 'Changed again' })

      const { summary, notes } = await page(id)
      expect({ summary: summary !== null, notes: notes !== null }).toEqual(left)
    }
  )

  it('never puts notes from Glean over ones its owner wrote first', async () => {
    const { id, recordId, again } = await imported({ summary: SUMMARY })
    await db.insert(meetingNote).values({ meetingId: id, content: 'Mine' })

    expect(await again({ summary: SUMMARY, notes: NOTES })).toBe('kept_sim_edit')

    expect((await page(id)).notes).toBe('Mine')
    expect((await recordOf(recordId)).reason).toBe('edited_in_sim')
  })

  it.each([
    ['another date', { startedAt: ENDED, endedAt: null }],
    ['another attendee', { attendees: [{ email: 'sam@example.test' }] }],
    ['another title', { title: 'Changed in Glean' }],
  ])('reports %s from Glean that a renamed meeting did not take', async (_, change) => {
    const { id, recordId, again } = await imported()
    await rename(id, 'My launch')
    const before = await page(id)
    const parts = { summary: SUMMARY, notes: NOTES }

    expect(await again(parts)).toBe('unchanged')
    expect((await recordOf(recordId)).reason).toBeNull()
    expect(await again(parts, change as Partial<GleanMeetingItem>)).toBe('kept_sim_edit')
    expect((await recordOf(recordId)).reason).toBe('edited_in_sim')
    expect(await page(id)).toEqual(before)
  })

  it('never writes a meeting its owner deleted, even once it is purged', async () => {
    const { id, recordId, again } = await imported()
    await remove(id)
    await db.delete(meeting).where(eq(meeting.id, id))

    expect(await again({ summary: 'Changed in Glean.' })).toBe('deleted_in_sim')
    expect((await recordOf(recordId)).pending).toBe(false)
    expect(await meetingsOf(owner)).toBe(0)
  })

  it('leaves a deleted meeting as it was, for its owner to restore', async () => {
    const { id, again } = await imported()
    await remove(id)

    expect(await again({ summary: 'Changed in Glean.' })).toBe('deleted_in_sim')

    await restore(id)
    expect((await page(id)).summary?.gist).toBe('The halyard launch moves to May.')
  })

  it('says which meetings link to Glean, for as long as what links there stays', async () => {
    const link = 'See https://example.glean.com/doc'
    const { recordId, again } = await imported({ summary: SUMMARY, notes: link })
    expect((await recordOf(recordId)).notes).toEqual(['glean_links'])

    await again({ summary: 'It moves to June.' })
    expect((await recordOf(recordId)).notes).toEqual(['glean_links'])
    await again({ summary: 'It moves to June.', notes: NOTES })
    expect((await recordOf(recordId)).notes).toEqual([])
  })

  it('has nothing to report once Glean has the name its owner gave the meeting', async () => {
    const { id, recordId, again } = await imported()
    await rename(id, 'My launch')

    const parts = { summary: SUMMARY, notes: NOTES }
    expect(await again(parts, { title: 'My launch' })).toBe('unchanged')
    expect((await recordOf(recordId)).reason).toBeNull()
  })

  it('never brings back the meetings of someone who left and came back', async () => {
    const { again } = await imported()
    await db.transaction((tx) => removeMemberMeetings(tx, { organizationId, userId: owner }))

    expect(await again({ summary: 'Changed in Glean.' })).toBe('deleted_in_sim')
  })
})

describe('an imported meeting among recorded ones', () => {
  it('is nothing to the recorder, the watchdogs or the summary job', async () => {
    const { id: meetingId } = await imported(undefined, { startedAt: ago(60_000), endedAt: null })
    const before = await meetingRow(meetingId)
    const base = { principal: as(owner) }
    const capture = 1
    const deviceId = generateId()
    const line = {
      seq: 0,
      capture,
      kind: 'speech' as const,
      track: 'me' as const,
      text: 'hello',
      startMs: 0,
      endMs: 1,
    }
    const requests = [
      startMeeting.execute({
        ...base,
        input: { organizationId, id: meetingId, timeZone: 'UTC', deviceId, takeover: true },
      }),
      recordMeetingHeartbeat.execute({
        ...base,
        input: { organizationId, meetingId, capture, status: 'recording' },
      }),
      appendMeetingLines.execute({ ...base, input: { organizationId, meetingId, lines: [line] } }),
      openMeetingSpeechSession.execute({
        ...base,
        input: { organizationId, meetingId, capture, track: 'me' },
      }),
      stopMeeting.execute({ ...base, input: { organizationId, meetingId, capture } }),
      resumeMeeting.execute({
        ...base,
        input: { organizationId, meetingId, capture: 2, deviceId },
      }),
    ]
    for (const { status, ...settled } of await Promise.allSettled(requests)) {
      expect(status).toBe('rejected')
      expect(settled).toMatchObject({ reason: { code: 'not_found' } })
    }
    await expect(
      retryMeetingSummary.execute({ ...base, input: { organizationId, meetingId } })
    ).rejects.toMatchObject({ code: 'conflict' })
    await endAbandonedRecordings()
    await failAbandonedSummaries()

    expect(await meetingRow(meetingId)).toEqual(before)
    const events = await db.$count(
      outboxEvent,
      sql`${outboxEvent.payload} ->> 'meetingId' = ${meetingId}`
    )
    expect(events).toBe(0)
  })

  it('never says its transcript was deleted or is held back, whatever the organization keeps', async () => {
    const { id } = await imported()
    await share(id)
    await db
      .update(organization)
      .set({
        dataRetentionSettings: { meetingTranscriptRetentionHours: 24 },
        meetingSettings: { transcriptSharing: false },
      })
      .where(eq(organization.id, organizationId))
    const recorded = await addMeeting(
      { userId: owner, organizationId },
      { startedAt: ago(48 * HOUR_MS) },
      1
    )

    await cleanUpMeetings(60_000)

    expect((await meetingRow(recorded)).transcriptDeletedAt).not.toBeNull()
    expect((await meetingRow(id)).transcriptDeletedAt).toBeNull()
    for (const userId of [owner, colleague]) {
      expect((await page(id, userId)).transcriptUnavailable).toBe('imported')
      expect(await reference(id, userId)).toContain('# Transcript\nNone: ')
    }
    expect((await page(recorded)).transcriptUnavailable).toBe('retention')
  })

  it('is shared, unshared, deleted and restored like any other, its notes never with it', async () => {
    const { id } = await imported()
    await share(id)

    const shared = await page(id, colleague)
    expect(shared.summary?.gist).toBe('The halyard launch moves to May.')
    expect(shared).toMatchObject({ importSource: 'glean', notes: null })
    expect(await reference(id, colleague)).not.toContain('severance')
    expect(await find('severance', colleague)).toEqual([])

    await unshareMeeting.execute({
      principal: as(owner),
      input: { organizationId, meetingId: id, userId: colleague },
    })
    await expect(page(id, colleague)).rejects.toMatchObject({ code: 'not_found' })
    await remove(id)
    await expect(page(id)).rejects.toMatchObject({ code: 'not_found' })
    await restore(id)
    expect((await page(id)).notes).toBe(NOTES)
  })
})

describe('what Search and chat are told', () => {
  it.each([
    ['its summary', 'budget', 'The budget is open'],
    ['its notes', 'severance', NOTES],
  ])('finds a meeting by %s and says where it came from', async (_, query, text) => {
    await imported()

    const [found] = await find(query)

    expect(found.documentName).toBe('Launch review (Mar 4, 2026, imported from Glean)')
    expect(found.content).toContain(text)
  })

  it('shows the notes of a meeting that has no summary, to its owner and nobody it is shared with', async () => {
    const { id } = await imported({ notes: NOTES })
    await share(id)

    for (const query of ['launch', '']) {
      expect((await find(query)).map(({ content }) => content)).toEqual([NOTES])
      const theirs = await find(query, colleague)
      expect(theirs).toHaveLength(1)
      expect(theirs[0].content).not.toContain('severance')
    }
  })

  it('gives a chat the summary and notes, and says what never came over', async () => {
    const both = await imported()
    const notesOnly = await imported({ notes: NOTES })

    const whole = await reference(both.id)
    expect(whole).toContain('Imported from Glean by: ')
    expect(whole).not.toContain('Recorded by')
    expect(whole).toContain('The budget is open')
    expect(whole).toContain(NOTES)
    expect(whole).toContain('# Transcript\nNone: ')
    expect(await reference(notesOnly.id)).toContain('# Summary\nNone: ')
  })

  it('still describes a recorded meeting as recorded', async () => {
    const id = await addMeeting({ userId: owner, organizationId })
    await db.insert(meetingNote).values({ meetingId: id, content: NOTES })

    expect(await page(id)).toMatchObject({ importSource: null, notes: null })
    const told = await reference(id)
    expect(told).toContain('Recorded by: ')
    expect(told).not.toContain('imported')
    const [found] = await find('standup')
    expect(found.documentName).not.toContain('imported')
    expect(found.content).not.toContain('severance')
  })
})
