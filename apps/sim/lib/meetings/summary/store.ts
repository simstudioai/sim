import { db } from '@sim/db'
import {
  meeting,
  meetingNote,
  meetingSegment,
  meetingSpeaker,
  meetingSummary,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, count, eq, gt, inArray, isNull, lt, max, notExists, or, sql } from 'drizzle-orm'
import { INFLIGHT_OUTBOX_STATUSES } from '@/lib/core/outbox/service'
import { runDetached } from '@/lib/core/utils/background'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { loadMeetingReader, type MeetingReader, transcriptUnavailable } from '@/lib/meetings/access'
import { selectAttendees } from '@/lib/meetings/attendees'
import { reconcileMeetingDoc } from '@/lib/meetings/documents/live'
import { deliverMeetingDocEvent } from '@/lib/meetings/documents/outbox'
import { namesLine, speakerNameColumn } from '@/lib/meetings/lines'
import { deleteSpeakerTurns } from '@/lib/meetings/speaker-turns'
import { replaceInferredNames, selectGivenNames, type SpeakerName } from '@/lib/meetings/speakers'
import type { SummaryRequest } from '@/lib/meetings/summary/event'
import type { SummaryLine } from '@/lib/meetings/summary/prompt'
import type { WrittenSummary } from '@/lib/meetings/summary/write'
import { titleAfterSummary } from '@/lib/meetings/title'

const logger = createLogger('MeetingSummaryStore')

const LINE_PAGE_SIZE = 500
/**
 * Longer than the last run of a request can outlast it: three tries of five minutes each. Until
 * then the request itself is in the outbox, however long the tries before that one take.
 */
const ABANDONED_AFTER_MS = 30 * 60_000

/** Why a summary could not be written, kept on the meeting for support. */
export type SummaryFailure =
  | 'usage_limit'
  | 'usage_unavailable'
  | 'invalid_output'
  | 'timed_out'
  | 'model_failed'
  /** The deployment's model has no credentials this organization may use, or they were refused. */
  | 'model_unavailable'
  /** Sim's own doing, such as a read of the database that failed. */
  | 'internal'
  | 'never_finished'

/** The meeting, if this is still the summary it waits for. */
export const awaitingSummary = ({ id, meetingId }: SummaryRequest) =>
  and(
    eq(meeting.id, meetingId),
    eq(meeting.status, 'processing'),
    eq(meeting.summaryRequestId, id),
    isNull(meeting.deletedAt)
  )

export async function awaitsSummary(request: SummaryRequest): Promise<boolean> {
  const [row] = await db.select({ id: meeting.id }).from(meeting).where(awaitingSummary(request))
  return row !== undefined
}

/** What the transcript holds now: lines are only ever added, so these numbers identify it. */
async function transcriptState(executor: DbOrTx, reader: MeetingReader, meetingId: string) {
  const [row] = await executor
    .select({
      unavailable: transcriptUnavailable(reader),
      lineCount: count(meetingSegment.seq),
      lastSeq: max(meetingSegment.seq),
      fullAtMs: meeting.transcriptFullAtMs,
    })
    .from(meeting)
    .leftJoin(meetingSegment, eq(meetingSegment.meetingId, meeting.id))
    .where(eq(meeting.id, meetingId))
    .groupBy(meeting.id)
  return {
    expired: row?.unavailable === 'retention',
    lineCount: row?.lineCount ?? 0,
    lastSeq: row?.lastSeq ?? null,
    fullAtMs: row?.fullAtMs ?? null,
  }
}

async function loadLines(meetingId: string): Promise<SummaryLine[]> {
  const lines: SummaryLine[] = []
  let afterSeq = -1
  for (;;) {
    const page = await db
      .select({
        seq: meetingSegment.seq,
        kind: meetingSegment.kind,
        track: meetingSegment.track,
        speakerLabel: meetingSegment.speakerLabel,
        speakerName: speakerNameColumn,
        text: meetingSegment.text,
        startMs: meetingSegment.startMs,
        endMs: meetingSegment.endMs,
      })
      .from(meetingSegment)
      .leftJoin(meetingSpeaker, namesLine)
      .where(and(eq(meetingSegment.meetingId, meetingId), gt(meetingSegment.seq, afterSeq)))
      .orderBy(asc(meetingSegment.seq))
      .limit(LINE_PAGE_SIZE)
    lines.push(...page)
    if (page.length < LINE_PAGE_SIZE) return lines
    afterSeq = page[page.length - 1].seq
  }
}

/** A meeting waiting for its summary, as it stands now, or null when it no longer is. */
export async function loadSummarySource(request: SummaryRequest) {
  const [row] = await db
    .select({
      id: meeting.id,
      startedAt: meeting.startedAt,
      timeZone: meeting.timeZone,
      title: meeting.title,
      calendarEvent: meeting.calendarEvent,
      ownerUserId: meeting.ownerUserId,
      ownerName: user.name,
      organizationId: meeting.organizationId,
      notes: meetingNote.content,
      /** Null when there are none. */
      notesVersion: meetingNote.version,
      editedByOwnerAt: meetingSummary.editedByOwnerAt,
      summaryVersion: meetingSummary.version,
    })
    .from(meeting)
    .innerJoin(user, eq(user.id, meeting.ownerUserId))
    .leftJoin(meetingNote, eq(meetingNote.meetingId, meeting.id))
    .leftJoin(meetingSummary, eq(meetingSummary.meetingId, meeting.id))
    .where(awaitingSummary(request))
  if (!row) return null
  const reader = await loadMeetingReader({
    userId: row.ownerUserId,
    organizationId: row.organizationId,
  })
  const [transcript, attendees, givenNames] = await Promise.all([
    transcriptState(db, reader, row.id),
    selectAttendees(eq(meeting.id, row.id)),
    selectGivenNames(db, row.id),
  ])
  return {
    ...row,
    attendees,
    givenNames,
    request,
    transcript,
    lines:
      transcript.expired || (row.editedByOwnerAt && row.summaryVersion !== request.replacesVersion)
        ? []
        : await loadLines(row.id),
  }
}

export type SummarySource = NonNullable<Awaited<ReturnType<typeof loadSummarySource>>>

/** The notes' version now, held until commit by the meeting's lock, which every writer takes. */
async function notesVersion(tx: DbTransaction, meetingId: string): Promise<number | null> {
  const [row] = await tx
    .select({ version: meetingNote.version })
    .from(meetingNote)
    .where(eq(meetingNote.meetingId, meetingId))
  return row?.version ?? null
}

function isSameNames(a: SpeakerName[], b: SpeakerName[]): boolean {
  const names = new Map(a.map(({ label, name }) => [label, name]))
  return a.length === b.length && b.every(({ label, name }) => names.get(label) === name)
}

/**
 * Finishes a meeting with its summary, or without one. Nothing is written when the meeting has
 * moved on since `source` was loaded: resumed, deleted, finished by another run, or given what the
 * summary would be missing: more lines or its end (`transcript_changed`), a calendar event linked
 * or unlinked (`event_changed`), other notes (`notes_changed`, the first time only), or a voice
 * named or renamed by its owner (`names_changed`). A page its
 * owner has edited stays as they left it, unless they asked for it to be written over and have not
 * edited it since. A transcript that has expired is summarized no more. A meeting nobody has named
 * takes the summary's title, and its voices the names the summary was written with.
 */
export async function saveSummary(
  source: SummarySource,
  summary: WrittenSummary | null
): Promise<
  | 'saved'
  | 'superseded'
  | 'transcript_changed'
  | 'event_changed'
  | 'notes_changed'
  | 'names_changed'
> {
  const reader = await loadMeetingReader({
    userId: source.ownerUserId,
    organizationId: source.organizationId,
  })
  let liveDocEvent: string | null = null
  const outcome = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        title: meeting.title,
        titleSource: meeting.titleSource,
        calendarEvent: meeting.calendarEvent,
      })
      .from(meeting)
      .where(awaitingSummary(source.request))
      .for('update')
    if (!current) return 'superseded'

    const transcript = await transcriptState(tx, reader, source.id)
    const now = new Date()
    let suggestedTitle = ''
    if (!transcript.expired) {
      if (
        transcript.lineCount !== source.transcript.lineCount ||
        transcript.lastSeq !== source.transcript.lastSeq ||
        transcript.fullAtMs !== source.transcript.fullAtMs
      ) {
        return 'transcript_changed'
      }
      if (summary) {
        if (current.calendarEvent?.linkedAt !== source.calendarEvent?.linkedAt)
          return 'event_changed'
        if (
          !source.request.isNotesRerun &&
          (await notesVersion(tx, source.id)) !== source.notesVersion
        )
          return 'notes_changed'
        if (!isSameNames(await selectGivenNames(tx, source.id), source.givenNames))
          return 'names_changed'
        const { title, speakerNames, ...page } = summary
        suggestedTitle = title
        const [written] = await tx
          .insert(meetingSummary)
          .values({ meetingId: source.id, ...page, generatedAt: now })
          .onConflictDoUpdate({
            target: meetingSummary.meetingId,
            set: {
              ...page,
              version: sql`${meetingSummary.version} + 1`,
              generatedAt: now,
              editedByOwnerAt: null,
            },
            // An edit is written over only when the owner asked for that, and made none since.
            setWhere: or(
              isNull(meetingSummary.editedByOwnerAt),
              source.request.replacesVersion === undefined
                ? undefined
                : eq(meetingSummary.version, source.request.replacesVersion)
            ),
          })
          .returning({ version: meetingSummary.version })
        if (written) {
          // Proven from this transcript, which is still the meeting's, as the summary was.
          if (speakerNames) await replaceInferredNames(tx, source.id, speakerNames)
          liveDocEvent = await reconcileMeetingDoc(tx, source.id, 'summary')
        }
      }
    }
    await tx
      .update(meeting)
      .set({
        ...titleAfterSummary(current, suggestedTitle),
        status: 'ready',
        statusReason: null,
        updatedAt: now,
      })
      .where(eq(meeting.id, source.id))
    // Its voices are named for good: only lines that come later would be named again.
    await deleteSpeakerTurns(tx, [source.id])
    return 'saved'
  })
  if (liveDocEvent) {
    const eventId = liveDocEvent
    runDetached('meeting-summary-live-doc', () => deliverMeetingDocEvent(eventId))
  }
  return outcome
}

/** Gives up on a summary, so that the owner can retry it. */
export async function failSummary(request: SummaryRequest, reason: SummaryFailure): Promise<void> {
  await db.transaction(async (tx) => {
    const failed = await tx
      .update(meeting)
      .set({ status: 'failed', statusReason: reason, updatedAt: new Date() })
      .where(awaitingSummary(request))
      .returning({ id: meeting.id })
    await deleteSpeakerTurns(
      tx,
      failed.map(({ id }) => id)
    )
  })
}

/**
 * Gives up on every summary that nothing will write, however that came about: the meeting waits,
 * and what it waits for is no longer in the outbox to be tried.
 */
export async function failAbandonedSummaries(): Promise<number> {
  const now = new Date()
  const live = db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.id, meeting.summaryRequestId),
        inArray(outboxEvent.status, [...INFLIGHT_OUTBOX_STATUSES])
      )
    )
  const failed = await db
    .update(meeting)
    .set({
      status: 'failed',
      statusReason: 'never_finished' satisfies SummaryFailure,
      updatedAt: now,
    })
    .where(
      and(
        /** Spelled out to match `meeting_processing_idx`. */
        sql`${meeting.status} = 'processing'`,
        isNull(meeting.deletedAt),
        lt(meeting.updatedAt, new Date(now.getTime() - ABANDONED_AFTER_MS)),
        notExists(live)
      )
    )
    .returning({ id: meeting.id })
  await deleteSpeakerTurns(
    db,
    failed.map(({ id }) => id)
  )
  for (const { id } of failed) logger.error('Gave up on a meeting summary', { meetingId: id })
  return failed.length
}
