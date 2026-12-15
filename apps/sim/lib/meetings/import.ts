import {
  type MeetingImportSource,
  meeting,
  meetingAttendee,
  meetingNote,
  meetingSummary,
  settings,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import {
  isValidEmailSyntax,
  normalizeEmail,
  toWellFormed,
  truncateAtCodePoint,
} from '@sim/utils/string'
import { isValidTimezone } from '@sim/utils/timezone'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import type { GleanImportNote } from '@/lib/glean/import/ledger'
import type { GleanItemWriter, GleanWriteResult } from '@/lib/glean/import/writer'
import type { GleanMeetingItem, GleanMeetingPart } from '@/lib/glean/types'
import { holdMembership, type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import { MEETING_TITLE_MAX_LENGTH } from '@/lib/meetings/constants'

const SOURCE: MeetingImportSource = 'glean'

/**
 * PostgreSQL refuses to index a text whose distinct words pass 1 MB, counted with what it adds to
 * each: up to three times the text's own size, when it is all hyphenated words.
 */
const PART_MAX_BYTES = 300_000
/** The first paragraph of a summary stands alone in lists, so one longer than this stays in the body. */
const GIST_MAX_LENGTH = 1_000
/** More people than any meeting's page or search is of use for. */
const MAX_ATTENDEES = 1_000

type Failure = Extract<GleanWriteResult, { outcome: 'failed' }>

/** What Glean gave of a meeting, fit to be stored. A part it did not give, or gave blank, is null. */
interface ImportedContent {
  title: string | null
  summary: { gist: string; body: string; generatedAt: Date | undefined } | null
  notes: string | null
  attendees: { email: string; name: string | null }[]
}

/** PostgreSQL text holds neither a NUL nor half of a surrogate pair. */
const storable = (text: string) => toWellFormed(text.replaceAll('\u0000', ''))

/** Without the blank lines around it. The first line keeps its indent, which Markdown reads. */
const unpadded = (markdown: string) => markdown.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd()

const partText = (part: GleanMeetingPart | undefined) =>
  unpadded(storable(part?.markdown ?? '')) || null

/**
 * A line that is not a paragraph's, that turns the one above it into a heading, or that ends in the
 * two spaces of a line break.
 */
const NOT_A_PARAGRAPH = /^( {4}|\t|\s*(#{1,6}(\s|$)|[-*+]\s|\d+[.)]\s|([-=*_]\s*){2,}$)|.* {2}$)/
/** Bold with a word at each end and a gap before it, which Markdown reads no other way. */
const BOLD = /(^|[\s(])\*\*([\p{L}\p{N}](?:[^*]*[\p{L}\p{N}])?)\*\*/gu
/** What may mean something else in Markdown than it does in plain text. */
const MARKDOWN = /[*_~`|[\]<>\\]|https?:\/\/|&#?\w+;/

/**
 * A summary as Sim keeps one: its first paragraph as the gist, the rest as the body. A gist is
 * shown as plain text, so a paragraph that is more than words in bold stays in the body.
 */
function splitSummary(markdown: string): { gist: string; body: string } {
  const whole = { gist: '', body: markdown }
  const [first] = markdown.split(/\r?\n[ \t]*\r?\n/, 1)
  if (first.length > GIST_MAX_LENGTH) return whole
  const lines = first.split(/\r?\n/)
  const gist = lines
    .map((line) => line.trim())
    .join(' ')
    .replace(BOLD, '$1$2')
  if (MARKDOWN.test(gist) || lines.some((line) => NOT_A_PARAGRAPH.test(line))) return whole
  return { gist, body: unpadded(markdown.slice(first.length)) }
}

function contentOf(item: GleanMeetingItem): ImportedContent | Failure {
  const summary = partText(item.parts.summary)
  const notes = partText(item.parts.notes)
  if (!summary && !notes)
    return {
      outcome: 'failed',
      reason: 'unexpected_shape',
      detail: 'The summary and the notes are both empty',
    }
  for (const [name, text] of Object.entries({ summary, notes })) {
    if (text && Buffer.byteLength(text) > PART_MAX_BYTES)
      return { outcome: 'failed', reason: 'too_large', detail: name }
  }
  const attendees = new Map<string, string | null>()
  for (const { email, name } of item.attendees) {
    const address = email && normalizeEmail(email)
    if (!address || !isValidEmailSyntax(address) || attendees.has(address)) continue
    attendees.set(address, (name && storable(name).trim()) || null)
  }
  return {
    title:
      truncateAtCodePoint(storable(item.title).trim(), MEETING_TITLE_MAX_LENGTH, '').trim() || null,
    summary: summary
      ? {
          ...splitSummary(summary),
          generatedAt: item.parts.summary?.updatedAt ?? item.updatedAt ?? item.createdAt,
        }
      : null,
    notes,
    attendees: [...attendees].slice(0, MAX_ATTENDEES).map(([email, name]) => ({ email, name })),
  }
}

/** Every time Glean says the item or one of its parts changed. */
const updateTimes = ({ updatedAt, parts }: GleanMeetingItem): number[] =>
  [updatedAt, parts.summary?.updatedAt, parts.notes?.updatedAt].flatMap((time) =>
    time ? [time.getTime()] : []
  )

/** When Glean last changed the meeting, where it says. */
function lastUpdated(item: GleanMeetingItem): Date | undefined {
  const times = updateTimes(item)
  return times.length ? new Date(Math.max(...times)) : undefined
}

/**
 * When the meeting took place. Without Glean's word for it, the first sign of its notes is the
 * closest there is, and then there is no telling how long it lasted.
 */
function timesOf(item: GleanMeetingItem): { startedAt: Date; endedAt: Date | null } | null {
  const { startedAt, endedAt, createdAt } = item
  if (startedAt) return { startedAt, endedAt: endedAt && endedAt >= startedAt ? endedAt : null }
  if (createdAt) return { startedAt: createdAt, endedAt: null }
  const times = updateTimes(item)
  return times.length ? { startedAt: new Date(Math.min(...times)), endedAt: null } : null
}

interface MeetingState {
  title: string
  summary: { version: number; editedByOwnerAt: Date | null } | null
  notes: { version: number } | null
}

/** Differs once the person has renamed the meeting or edited its summary or notes. */
function revisionOf({ title, summary, notes }: MeetingState): string {
  return sha256Hex(
    JSON.stringify([
      title,
      summary?.version ?? null,
      summary?.editedByOwnerAt?.toISOString() ?? null,
      notes?.version ?? null,
    ])
  )
}

function notesOf(...texts: (string | null | undefined)[]): GleanImportNote[] {
  return texts.some((text) => text && /https?:\/\/([\w-]+\.)*glean\.com\b/i.test(text))
    ? ['glean_links']
    : []
}

/** Adds the people not listed yet, telling whether there were any. */
async function addAttendees(
  tx: DbTransaction,
  meetingId: string,
  attendees: ImportedContent['attendees']
): Promise<boolean> {
  if (attendees.length === 0) return false
  const added = await tx
    .insert(meetingAttendee)
    .values(attendees.map((attendee) => ({ meetingId, ...attendee })))
    .onConflictDoNothing()
    .returning({ email: meetingAttendee.email })
  return added.length > 0
}

const summaryState = {
  version: meetingSummary.version,
  editedByOwnerAt: meetingSummary.editedByOwnerAt,
} as const

/** A summary or notes the import did not find are added, never put over ones made meanwhile. */
async function saveSummary(
  tx: DbTransaction,
  meetingId: string,
  current: MeetingState['summary'],
  values: Pick<typeof meetingSummary.$inferInsert, 'gist' | 'body' | 'generatedAt'>
): Promise<MeetingState['summary']> {
  const [saved] = current
    ? await tx
        .update(meetingSummary)
        .set({ ...values, version: current.version + 1 })
        .where(eq(meetingSummary.meetingId, meetingId))
        .returning(summaryState)
    : await tx
        .insert(meetingSummary)
        .values({ meetingId, ...values })
        .returning(summaryState)
  return saved
}

async function saveNotes(
  tx: DbTransaction,
  meetingId: string,
  current: MeetingState['notes'],
  content: string
): Promise<MeetingState['notes']> {
  const version = (current?.version ?? 0) + 1
  if (current)
    await tx
      .update(meetingNote)
      .set({ content, version, updatedAt: new Date() })
      .where(eq(meetingNote.meetingId, meetingId))
  else await tx.insert(meetingNote).values({ meetingId, content, version })
  return { version }
}

/** The person's time zone, which an imported meeting's date is told in. */
async function timeZoneOf(tx: DbTransaction, userId: string): Promise<string> {
  const [row] = await tx
    .select({ timeZone: settings.timezone })
    .from(settings)
    .where(eq(settings.userId, userId))
  return row?.timeZone && isValidTimezone(row.timeZone) ? row.timeZone : 'UTC'
}

async function createMeeting(
  tx: DbTransaction,
  person: MeetingActor,
  item: GleanMeetingItem,
  content: ImportedContent
): Promise<GleanWriteResult> {
  const { parts, externalId } = item
  /** Deleted ones too: without its record there is no telling what the person did with it. */
  const [existing] = await tx
    .select({ id: meeting.id })
    .from(meeting)
    .where(
      and(
        ownedMeetings(person),
        eq(meeting.importSource, SOURCE),
        inArray(
          meeting.importExternalId,
          [externalId, parts.summary?.externalId, parts.notes?.externalId].filter(
            (id) => id !== undefined
          )
        )
      )
    )
    .limit(1)
  if (existing) return { outcome: 'skipped', reason: 'already_in_sim' }

  const times = timesOf(item)
  if (!times)
    return {
      outcome: 'failed',
      reason: 'missing_date',
      detail: 'No meeting, created or updated date',
    }
  const id = generateId()
  const title = content.title ?? 'Untitled meeting'
  await tx.insert(meeting).values({
    id,
    ownerUserId: person.userId,
    organizationId: person.organizationId,
    title,
    status: 'ready',
    importSource: SOURCE,
    importExternalId: externalId,
    ...times,
    timeZone: await timeZoneOf(tx, person.userId),
    updatedAt: lastUpdated(item) ?? times.startedAt,
  })
  const state: MeetingState = { title, summary: null, notes: null }
  if (content.summary)
    state.summary = await saveSummary(tx, id, null, {
      ...content.summary,
      generatedAt: content.summary.generatedAt ?? times.startedAt,
    })
  if (content.notes) state.notes = await saveNotes(tx, id, null, content.notes)
  await addAttendees(tx, id, content.attendees)
  return {
    outcome: 'created',
    object: { type: 'meeting', id, revision: revisionOf(state) },
    notes: notesOf(content.summary?.gist, content.summary?.body, content.notes),
  }
}

/**
 * The meeting an import made, alone with it until commit, or null once the person deleted it or
 * left. The summary and notes are locked too, since an edit of one need not touch the meeting.
 */
async function lockMeeting(tx: DbTransaction, person: MeetingActor, meetingId: string) {
  const [row] = await tx
    .select({ title: meeting.title, startedAt: meeting.startedAt, endedAt: meeting.endedAt })
    .from(meeting)
    .where(
      and(
        eq(meeting.id, meetingId),
        ownedMeetings(person),
        eq(meeting.importSource, SOURCE),
        isNull(meeting.deletedAt)
      )
    )
    .for('update')
  if (!row) return null
  const [summary] = await tx
    .select({ ...summaryState, gist: meetingSummary.gist, body: meetingSummary.body })
    .from(meetingSummary)
    .where(eq(meetingSummary.meetingId, meetingId))
    .for('update')
  const [notes] = await tx
    .select({ version: meetingNote.version, content: meetingNote.content })
    .from(meetingNote)
    .where(eq(meetingNote.meetingId, meetingId))
    .for('update')
  return { ...row, id: meetingId, summary: summary ?? null, notes: notes ?? null }
}

type LockedMeeting = NonNullable<Awaited<ReturnType<typeof lockMeeting>>>

/**
 * Only Glean's own word for when the meeting took place moves it: a stand-in would follow every
 * later change to the notes.
 */
function movedTimes(current: LockedMeeting, item: GleanMeetingItem) {
  if (!item.startedAt) return null
  const { startedAt } = item
  const end = item.endedAt ?? current.endedAt
  const endedAt = end && end >= startedAt ? end : null
  const moved =
    startedAt.getTime() !== current.startedAt.getTime() ||
    endedAt?.getTime() !== current.endedAt?.getTime()
  return moved ? { startedAt, endedAt } : null
}

/**
 * Brings a meeting nobody has edited up to what Glean holds now. Its rows are as the last import
 * left them, so what differs from them is what changed in Glean. A part Glean no longer gives stays.
 */
async function updateMeeting(
  tx: DbTransaction,
  current: LockedMeeting,
  item: GleanMeetingItem,
  content: ImportedContent
): Promise<GleanWriteResult> {
  const { id } = current
  const title = content.title ?? current.title
  const times = movedTimes(current, item)
  const { summary, notes } = content
  const summaryChanged =
    summary !== null &&
    (summary.gist !== current.summary?.gist || summary.body !== current.summary.body)
  const notesChanged = notes !== null && notes !== current.notes?.content
  const joined = await addAttendees(tx, id, content.attendees)
  if (title === current.title && !times && !summaryChanged && !notesChanged && !joined)
    return { outcome: 'unchanged' }

  const updatedAt = lastUpdated(item) ?? new Date()
  await tx
    .update(meeting)
    .set({ title, ...times, updatedAt })
    .where(eq(meeting.id, id))
  const state: MeetingState = { title, summary: current.summary, notes: current.notes }
  if (summaryChanged)
    state.summary = await saveSummary(tx, id, current.summary, {
      ...summary,
      generatedAt: summary.generatedAt ?? updatedAt,
    })
  if (notesChanged) state.notes = await saveNotes(tx, id, current.notes, notes)
  return {
    outcome: 'updated',
    object: { type: 'meeting', id, revision: revisionOf(state) },
    notes: notesOf(
      (summary ?? current.summary)?.gist,
      (summary ?? current.summary)?.body,
      notes ?? current.notes?.content
    ),
  }
}

/**
 * Turns a past meeting of the person's from Glean into a meeting in Sim, private to them, with
 * Glean's summary and their typed notes and no transcript. The caller's `item.externalId` is the ID
 * its record first listed the meeting under, which the meeting keeps for life.
 */
export const gleanMeetingWriter: GleanItemWriter<'meeting'> = {
  kind: 'meeting',
  async write(tx, { person, item, prior }) {
    await holdMembership(tx, person)
    const current = prior && (await lockMeeting(tx, person, prior.object.id))
    if (prior && !current) return { outcome: 'deleted_in_sim' }
    if (!item.ownedByCaller) return { outcome: 'skipped', reason: 'not_owned' }
    if (current && revisionOf(current) !== prior.object.revision)
      return { outcome: 'kept_sim_edit' }
    const content = contentOf(item)
    if ('outcome' in content) return content
    return current
      ? updateMeeting(tx, current, item, content)
      : createMeeting(tx, person, item, content)
  },
}
