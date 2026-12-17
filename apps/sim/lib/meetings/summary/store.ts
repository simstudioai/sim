import { db } from '@sim/db'
import {
  meeting,
  meetingNote,
  meetingSegment,
  meetingSummary,
  outboxEvent,
  user,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, count, eq, gt, inArray, isNull, lt, max, notExists, sql } from 'drizzle-orm'
import { INFLIGHT_OUTBOX_STATUSES } from '@/lib/core/outbox/service'
import type { DbOrTx } from '@/lib/db/types'
import { loadMeetingReader, type MeetingReader, transcriptUnavailable } from '@/lib/meetings/access'
import type { SummaryRequest } from '@/lib/meetings/summary/event'
import type { SummaryLine } from '@/lib/meetings/summary/prompt'
import type { WrittenSummary } from '@/lib/meetings/summary/write'
import { automaticTitle } from '@/lib/meetings/title'

const logger = createLogger('MeetingSummaryStore')

const LINE_PAGE_SIZE = 500
/**
 * Longer than the last run of a request can outlast it: three tries of five minutes each. Until
 * then the request itself is in the outbox, however long the tries before that one take.
 */
const ABANDONED_AFTER_MS = 30 * 60_000
/** Many times a three-hour meeting. A transcript past it is summarized up to here. */
const TRANSCRIPT_MAX_CHARS = 1_200_000

/** Why a summary could not be written, kept on the meeting for support. */
export type SummaryFailure =
  | 'usage_limit'
  | 'usage_unavailable'
  | 'invalid_output'
  | 'timed_out'
  | 'model_failed'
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
  let chars = 0
  let afterSeq = -1
  for (;;) {
    const page = await db
      .select({
        seq: meetingSegment.seq,
        kind: meetingSegment.kind,
        track: meetingSegment.track,
        speakerLabel: meetingSegment.speakerLabel,
        text: meetingSegment.text,
        startMs: meetingSegment.startMs,
        endMs: meetingSegment.endMs,
      })
      .from(meetingSegment)
      .where(and(eq(meetingSegment.meetingId, meetingId), gt(meetingSegment.seq, afterSeq)))
      .orderBy(asc(meetingSegment.seq))
      .limit(LINE_PAGE_SIZE)
    for (const line of page) {
      chars += line.text.length
      if (chars > TRANSCRIPT_MAX_CHARS) return lines
      lines.push(line)
    }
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
      editedByOwnerAt: meetingSummary.editedByOwnerAt,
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
  const transcript = await transcriptState(db, reader, row.id)
  return {
    ...row,
    request,
    transcript,
    lines: transcript.expired || row.editedByOwnerAt ? [] : await loadLines(row.id),
  }
}

export type SummarySource = NonNullable<Awaited<ReturnType<typeof loadSummarySource>>>

/**
 * Finishes a meeting with its summary, or without one. Nothing is written when the meeting has
 * moved on since `source` was loaded: resumed, deleted, finished by another run, or
 * (`transcript_changed`) given more lines or its end, which the summary would be missing. A page
 * its owner has edited stays as they left it, and a transcript that has expired is summarized no
 * more. A meeting still under its automatic title takes the summary's.
 */
export async function saveSummary(
  source: SummarySource,
  summary: WrittenSummary | null
): Promise<'saved' | 'superseded' | 'transcript_changed'> {
  const reader = await loadMeetingReader({
    userId: source.ownerUserId,
    organizationId: source.organizationId,
  })
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ title: meeting.title, startedAt: meeting.startedAt, timeZone: meeting.timeZone })
      .from(meeting)
      .where(awaitingSummary(source.request))
      .for('update')
    if (!current) return 'superseded'

    const transcript = await transcriptState(tx, reader, source.id)
    const now = new Date()
    let { title } = current
    if (!transcript.expired) {
      if (
        transcript.lineCount !== source.transcript.lineCount ||
        transcript.lastSeq !== source.transcript.lastSeq ||
        transcript.fullAtMs !== source.transcript.fullAtMs
      ) {
        return 'transcript_changed'
      }
      if (summary) {
        const { title: suggested, ...page } = summary
        if (suggested && title === automaticTitle(current)) title = suggested
        await tx
          .insert(meetingSummary)
          .values({ meetingId: source.id, ...page, generatedAt: now })
          .onConflictDoUpdate({
            target: meetingSummary.meetingId,
            set: {
              ...page,
              version: sql`${meetingSummary.version} + 1`,
              generatedAt: now,
            },
            setWhere: isNull(meetingSummary.editedByOwnerAt),
          })
      }
    }
    await tx
      .update(meeting)
      .set({ title, status: 'ready', statusReason: null, updatedAt: now })
      .where(eq(meeting.id, source.id))
    return 'saved'
  })
}

/** Gives up on a summary, so that the owner can retry it. */
export async function failSummary(request: SummaryRequest, reason: SummaryFailure): Promise<void> {
  await db
    .update(meeting)
    .set({ status: 'failed', statusReason: reason, updatedAt: new Date() })
    .where(awaitingSummary(request))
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
  for (const { id } of failed) logger.error('Gave up on a meeting summary', { meetingId: id })
  return failed.length
}
