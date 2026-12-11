import { db } from '@sim/db'
import { meeting, meetingNote, meetingSegment, meetingSummary, user } from '@sim/db/schema'
import { and, asc, count, eq, gt, isNull, max, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { loadMeetingReader, type MeetingReader, transcriptUnavailable } from '@/lib/meetings/access'
import type { SummaryLine } from '@/lib/meetings/summary/prompt'
import type { WrittenSummary } from '@/lib/meetings/summary/write'

const LINE_PAGE_SIZE = 500
/** Many times a three-hour meeting. A transcript past it is summarized up to here. */
const TRANSCRIPT_MAX_CHARS = 1_200_000

/** Why a summary could not be written, kept on the meeting for support. */
export type SummaryFailure =
  | 'usage_limit'
  | 'invalid_output'
  | 'timed_out'
  | 'model_failed'
  | 'transcript_changed'
  | 'never_finished'

/** One ending of a meeting. Resuming and stopping it again makes another. */
interface MeetingEnding {
  capture: number
  endedAt: Date | null
}

const awaitingSummary = (meetingId: string) =>
  and(eq(meeting.id, meetingId), eq(meeting.status, 'processing'), isNull(meeting.deletedAt))

function sameEnding({ capture, endedAt }: MeetingEnding) {
  return and(
    eq(meeting.capture, capture),
    endedAt ? eq(meeting.endedAt, endedAt) : isNull(meeting.endedAt)
  )
}

export async function awaitsSummary(meetingId: string): Promise<boolean> {
  const [row] = await db.select({ id: meeting.id }).from(meeting).where(awaitingSummary(meetingId))
  return row !== undefined
}

/** What the transcript holds now: lines are only ever added, so these two numbers identify it. */
async function transcriptState(executor: DbOrTx, reader: MeetingReader, meetingId: string) {
  const [row] = await executor
    .select({
      unavailable: transcriptUnavailable(reader),
      lineCount: count(meetingSegment.seq),
      lastSeq: max(meetingSegment.seq),
    })
    .from(meeting)
    .leftJoin(meetingSegment, eq(meetingSegment.meetingId, meeting.id))
    .where(eq(meeting.id, meetingId))
    .groupBy(meeting.id)
  return {
    expired: row?.unavailable === 'retention',
    lineCount: row?.lineCount ?? 0,
    lastSeq: row?.lastSeq ?? null,
  }
}

async function loadLines(meetingId: string): Promise<SummaryLine[]> {
  const lines: SummaryLine[] = []
  let chars = 0
  let afterSeq = -1
  while (chars < TRANSCRIPT_MAX_CHARS) {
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
      lines.push(line)
    }
    if (page.length < LINE_PAGE_SIZE) break
    afterSeq = page[page.length - 1].seq
  }
  return lines
}

/** A meeting waiting for its summary, as it stands now, or null when it no longer is. */
export async function loadSummarySource(meetingId: string) {
  const [row] = await db
    .select({
      id: meeting.id,
      capture: meeting.capture,
      endedAt: meeting.endedAt,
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
    .where(awaitingSummary(meetingId))
  if (!row) return null
  const reader = await loadMeetingReader({
    userId: row.ownerUserId,
    organizationId: row.organizationId,
  })
  const transcript = await transcriptState(db, reader, meetingId)
  return {
    ...row,
    transcript,
    lines: transcript.expired || row.editedByOwnerAt ? [] : await loadLines(meetingId),
  }
}

export type SummarySource = NonNullable<Awaited<ReturnType<typeof loadSummarySource>>>

/**
 * Finishes a meeting with its summary, or without one. Nothing is written when the meeting has
 * moved on since `source` was loaded: resumed, deleted, finished by another run, or
 * (`transcript_changed`) given more lines, which the summary would be missing. A page its owner has
 * edited stays as they left it, and a transcript that has expired is summarized no more.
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
      .select({ id: meeting.id })
      .from(meeting)
      .where(and(awaitingSummary(source.id), sameEnding(source)))
      .for('update')
    if (!current) return 'superseded'

    const transcript = await transcriptState(tx, reader, source.id)
    const now = new Date()
    if (!transcript.expired) {
      if (
        transcript.lineCount !== source.transcript.lineCount ||
        transcript.lastSeq !== source.transcript.lastSeq
      ) {
        return 'transcript_changed'
      }
      if (summary) {
        await tx
          .insert(meetingSummary)
          .values({ meetingId: source.id, ...summary, generatedAt: now })
          .onConflictDoUpdate({
            target: meetingSummary.meetingId,
            set: {
              ...summary,
              version: sql`${meetingSummary.version} + 1`,
              generatedAt: now,
            },
            setWhere: isNull(meetingSummary.editedByOwnerAt),
          })
      }
    }
    await tx
      .update(meeting)
      .set({ status: 'ready', statusReason: null, updatedAt: now })
      .where(eq(meeting.id, source.id))
    return 'saved'
  })
}

/** Gives up on a summary, so that the owner can retry it. */
export async function failSummary(
  meetingId: string,
  reason: SummaryFailure,
  ending?: MeetingEnding
): Promise<void> {
  await db
    .update(meeting)
    .set({ status: 'failed', statusReason: reason, updatedAt: new Date() })
    .where(and(awaitingSummary(meetingId), ending ? sameEnding(ending) : undefined))
}
