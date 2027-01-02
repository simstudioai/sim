import { db } from '@sim/db'
import {
  meeting,
  meetingNote,
  meetingSegment,
  meetingSpeaker,
  meetingSummary,
  organization,
  user,
} from '@sim/db/schema'
import { and, asc, eq, gt, gte, isNotNull, isNull, or } from 'drizzle-orm'
import {
  type CursorKey,
  type KeysetKey,
  keysetOrderBy,
  keysetPage,
  type ListSortOrder,
  preciseTimestampKey,
  preciseTimestampText,
  resumeKeyset,
  searchFilter,
  textKey,
} from '@/lib/api/list-query'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  holdMembership,
  type MeetingActor,
  type MeetingReader,
  ownedMeetings,
  readableMeetings,
  sharedMeetings,
  transcriptUnavailable,
} from '@/lib/meetings/access'
import { selectAttendees } from '@/lib/meetings/attendees'
import { MEETING_LIST_PAGE_SIZE, MEETING_TRANSCRIPT_PAGE_SIZE } from '@/lib/meetings/constants'
import { retireMeetingDocs } from '@/lib/meetings/documents/live'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { lineColumns, namesLine } from '@/lib/meetings/lines'
import { isActive } from '@/lib/meetings/recording'
import { purgeCutoff } from '@/lib/meetings/retention'
import { selectSpeakerNames } from '@/lib/meetings/speakers'
import { requestSummary } from '@/lib/meetings/summary/request'

export type MeetingView = 'all' | 'mine' | 'shared' | 'deleted'

const listColumns = {
  id: meeting.id,
  title: meeting.title,
  status: meeting.status,
  startedAt: meeting.startedAt,
  startedAtCursor: preciseTimestampText(meeting.startedAt),
  endedAt: meeting.endedAt,
  deletedAt: meeting.deletedAt,
  deletedAtCursor: preciseTimestampText(meeting.deletedAt),
  gist: meetingSummary.gist,
  ownerId: user.id,
  ownerName: user.name,
} as const

interface MeetingListRow {
  id: string
  startedAtCursor: string
  deletedAtCursor: string | null
}

const listKeys = [
  preciseTimestampKey(meeting.startedAt, (row) => row.startedAtCursor),
  textKey(meeting.id, (row) => row.id),
] as const satisfies readonly KeysetKey<MeetingListRow>[]

/** Recently deleted reads newest deletion first, so its default sort holds across pages. */
const deletedKeys = [
  preciseTimestampKey(meeting.deletedAt, (row) => row.deletedAtCursor ?? ''),
  textKey(meeting.id, (row) => row.id),
] as const satisfies readonly KeysetKey<MeetingListRow>[]

/**
 * Deleted by its owner, rather than by their leaving the organization, and not yet due to be
 * purged: one past its organization's retention stays gone, even before its purge has begun.
 */
async function restorable(executor: DbOrTx, organizationId: string) {
  const [owner] = await executor
    .select({ retention: organization.dataRetentionSettings })
    .from(organization)
    .where(eq(organization.id, organizationId))
  if (!owner) throw new MeetingNotFoundError()
  const cutoff = purgeCutoff(owner.retention)
  return and(
    isNotNull(meeting.deletedAt),
    isNull(meeting.ownerLeftAt),
    isNull(meeting.purgeStartedAt),
    cutoff ? gte(meeting.deletedAt, cutoff) : undefined
  )
}

async function viewCondition(actor: MeetingActor, view: MeetingView) {
  switch (view) {
    case 'all':
      return readableMeetings(actor)
    case 'mine':
      return and(ownedMeetings(actor), isNull(meeting.deletedAt))
    case 'shared':
      return sharedMeetings(actor)
    case 'deleted':
      return and(ownedMeetings(actor), await restorable(db, actor.organizationId))
  }
}

/**
 * One page of a person's meetings, newest first unless asked otherwise (Recently deleted by when each
 * was deleted); with a `search`, only those
 * whose title or summary holds it.
 */
export async function listMeetings(
  actor: MeetingActor,
  {
    view,
    search,
    sortOrder = 'desc',
    limit = MEETING_LIST_PAGE_SIZE,
    cursorKeys,
  }: {
    view: MeetingView
    search?: string
    sortOrder?: ListSortOrder
    limit?: number
    cursorKeys?: CursorKey[]
  }
) {
  const matches = search
    ? or(searchFilter(meeting.title, search), searchFilter(meetingSummary.gist, search))
    : undefined
  const keys = view === 'deleted' ? deletedKeys : listKeys
  const rows = await db
    .select(listColumns)
    .from(meeting)
    .innerJoin(user, eq(user.id, meeting.ownerUserId))
    .leftJoin(meetingSummary, eq(meetingSummary.meetingId, meeting.id))
    .where(
      and(await viewCondition(actor, view), matches, resumeKeyset(keys, cursorKeys, sortOrder))
    )
    .orderBy(...keysetOrderBy(keys, sortOrder))
    .limit(limit + 1)
  return keysetPage(keys, rows, limit)
}

/**
 * A meeting as this reader may see it, and why its transcript is out of reach if it is. Only its
 * owner sees what its calendar event says, beyond when it was and who was invited.
 */
export async function getMeeting(reader: MeetingReader, meetingId: string) {
  const readable = and(eq(meeting.id, meetingId), readableMeetings(reader))
  const [[row], attendees, speakers] = await Promise.all([
    db
      .select({
        id: meeting.id,
        title: meeting.title,
        status: meeting.status,
        statusReason: meeting.statusReason,
        capture: meeting.capture,
        startedAt: meeting.startedAt,
        endedAt: meeting.endedAt,
        timeZone: meeting.timeZone,
        ownerUserId: meeting.ownerUserId,
        ownerName: user.name,
        recorderDeviceId: meeting.recorderDeviceId,
        transcriptUnavailable: transcriptUnavailable(reader),
        transcriptFullAtMs: meeting.transcriptFullAtMs,
        transcriptRevision: meeting.transcriptRevision,
        gist: meetingSummary.gist,
        body: meetingSummary.body,
        editedByOwnerAt: meetingSummary.editedByOwnerAt,
        importSource: meeting.importSource,
        calendarEvent: meeting.calendarEvent,
        callNoticePostedAt: meeting.callNoticePostedAt,
        callNoticePostedIn: meeting.callNoticePostedIn,
        notes: meetingNote.content,
      })
      .from(meeting)
      .innerJoin(user, eq(user.id, meeting.ownerUserId))
      .leftJoin(meetingSummary, eq(meetingSummary.meetingId, meeting.id))
      .leftJoin(
        meetingNote,
        and(eq(meetingNote.meetingId, meeting.id), eq(meeting.ownerUserId, reader.userId))
      )
      .where(readable),
    selectAttendees(readable),
    selectSpeakerNames(meetingId),
  ])
  if (!row) throw new MeetingNotFoundError()
  const { calendarEvent: event, callNoticePostedAt, callNoticePostedIn, ...rest } = row
  const isOwner = row.ownerUserId === reader.userId
  return {
    ...rest,
    isOwner,
    callNotice:
      isOwner && callNoticePostedAt && callNoticePostedIn
        ? { postedIn: callNoticePostedIn, postedAt: callNoticePostedAt }
        : null,
    attendees,
    /** Names come from what was said, so they go where the transcript goes. */
    speakers: row.transcriptUnavailable === null ? speakers : [],
    calendarEvent: event && {
      startsAt: event.scheduledStart,
      endsAt: event.scheduledEnd,
      title: (isOwner && event.title) || null,
      description: (isOwner && event.description) || null,
    },
  }
}

/** Transcript lines after `afterSeq`, in order. An unreadable transcript is refused. */
export async function readTranscript(
  reader: MeetingReader,
  {
    meetingId,
    afterSeq,
    limit = MEETING_TRANSCRIPT_PAGE_SIZE,
  }: { meetingId: string; afterSeq?: number; limit?: number }
) {
  const rows = await db
    .select(lineColumns)
    .from(meetingSegment)
    .innerJoin(meeting, eq(meeting.id, meetingSegment.meetingId))
    .leftJoin(meetingSpeaker, namesLine)
    .where(
      and(
        eq(meetingSegment.meetingId, meetingId),
        readableMeetings(reader),
        isNull(transcriptUnavailable(reader)),
        afterSeq === undefined ? undefined : gt(meetingSegment.seq, afterSeq)
      )
    )
    .orderBy(asc(meetingSegment.seq))
    .limit(limit + 1)
  if (rows.length === 0 && (await getMeeting(reader, meetingId)).transcriptUnavailable)
    throw new ForbiddenOperationError(
      'TRANSCRIPT_UNAVAILABLE',
      'The transcript of this meeting is not available'
    )
  const lines = rows.slice(0, limit)
  return {
    lines,
    nextAfterSeq: rows.length > limit ? (lines.at(-1)?.seq ?? null) : null,
  }
}

function ownMeeting(actor: MeetingActor, meetingId: string) {
  return and(eq(meeting.id, meetingId), ownedMeetings(actor))
}

export async function renameMeeting(
  actor: MeetingActor,
  { meetingId, title }: { meetingId: string; title: string }
): Promise<void> {
  const renamed = await db
    .update(meeting)
    .set({ title, titleSource: 'owner', updatedAt: new Date() })
    .where(and(ownMeeting(actor, meetingId), isNull(meeting.deletedAt)))
    .returning({ id: meeting.id })
  if (renamed.length === 0) throw new MeetingNotFoundError()
}

/**
 * Moves a meeting to Recently deleted. One still recording must be stopped first. Returns the
 * outbox events that close its documents where they are open.
 */
export async function deleteMeeting(actor: MeetingActor, meetingId: string): Promise<string[]> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ status: meeting.status })
      .from(meeting)
      .where(and(ownMeeting(actor, meetingId), isNull(meeting.deletedAt)))
      .for('update')
    if (!row) throw new MeetingNotFoundError()
    if (isActive(row))
      throw new OrchestrationError('conflict', 'Stop the recording before deleting the meeting')
    const now = new Date()
    await tx
      .update(meeting)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(meeting.id, meetingId))
    return retireMeetingDocs(tx, meetingId)
  })
}

/**
 * Brings a deleted meeting back, with the people it was shared with who are still members. One due
 * to be purged stays gone, even before its purge has begun.
 */
export async function restoreMeeting(
  actor: MeetingActor,
  meetingId: string,
  /** Runs in the transaction that brings the meeting back. */
  onRestored: (tx: DbTransaction) => Promise<void>
): Promise<void> {
  await db.transaction(async (tx) => {
    await holdMembership(tx, actor)
    const [restored] = await tx
      .update(meeting)
      .set({ deletedAt: null, updatedAt: new Date() })
      .where(and(ownMeeting(actor, meetingId), await restorable(tx, actor.organizationId)))
      .returning({
        id: meeting.id,
        status: meeting.status,
        capture: meeting.capture,
        endedAt: meeting.endedAt,
      })
    if (!restored) throw new MeetingNotFoundError()
    if (restored.status === 'processing') await requestSummary(tx, restored)
    await onRestored(tx)
  })
}
