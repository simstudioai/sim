import { db } from '@sim/db'
import { meeting, meetingAttendee } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import type { MeetingTime } from '@/lib/meetings/calendar/events'
import type { CalendarEvent, CalendarProvider } from '@/lib/meetings/calendar/source'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { titleWithoutEvent } from '@/lib/meetings/title'

function selectOwnMeeting(executor: DbOrTx, actor: MeetingActor, meetingId: string) {
  return executor
    .select({
      title: meeting.title,
      titleSource: meeting.titleSource,
      startedAt: meeting.startedAt,
      endedAt: meeting.endedAt,
      calendarEvent: meeting.calendarEvent,
      importSource: meeting.importSource,
    })
    .from(meeting)
    .where(and(eq(meeting.id, meetingId), ownedMeetings(actor), isNull(meeting.deletedAt)))
}

/**
 * When a meeting took place, for its owner to find its event. An imported one came with the people
 * invited to it, which linking would replace and unlinking could not bring back.
 */
export async function readLinkableMeeting(
  actor: MeetingActor,
  meetingId: string
): Promise<MeetingTime> {
  const [own] = await selectOwnMeeting(db, actor, meetingId)
  if (!own) throw new MeetingNotFoundError()
  if (own.importSource)
    throw new OrchestrationError('conflict', "An imported meeting can't be linked to an event")
  return { startedAt: own.startedAt, endedAt: own.endedAt }
}

/** Gives a meeting its event, with the people invited to it, in place of any earlier one. */
export async function linkEvent(
  actor: MeetingActor,
  meetingId: string,
  {
    provider,
    event,
    keepsLinked = false,
  }: {
    provider: CalendarProvider
    event: CalendarEvent
    /** Leaves a meeting that already has an event as it is. */
    keepsLinked?: boolean
  },
  /** Runs in the transaction that links it. */
  onLinked: (tx: DbTransaction) => Promise<void>
): Promise<void> {
  const { calendarId, eventId, iCalUid, recurringEventId, title, description, attendees } = event
  await db.transaction(async (tx) => {
    const [own] = await selectOwnMeeting(tx, actor, meetingId).for('update')
    if (!own) throw new MeetingNotFoundError()
    if (keepsLinked && own.calendarEvent) return
    const now = new Date()
    const current = titleWithoutEvent(own)
    const isRenamed = title !== undefined && current.titleSource !== 'owner'
    await tx
      .update(meeting)
      .set({
        ...(isRenamed ? { title, titleSource: 'calendar' } : current),
        calendarEvent: {
          provider,
          calendarId,
          eventId,
          linkedAt: now.toISOString(),
          iCalUid,
          recurringEventId,
          scheduledStart: event.startsAt.toISOString(),
          scheduledEnd: event.endsAt.toISOString(),
          title,
          description,
          ownAddress: event.ownAddress,
          replacedTitle: isRenamed ? current : undefined,
        },
        updatedAt: now,
      })
      .where(eq(meeting.id, meetingId))
    await tx.delete(meetingAttendee).where(eq(meetingAttendee.meetingId, meetingId))
    if (attendees.length > 0)
      await tx
        .insert(meetingAttendee)
        .values(attendees.map((attendee) => ({ meetingId, ...attendee })))
    await onLinked(tx)
  })
}

/** Takes a meeting's event away, with everything that came from it. */
export async function unlinkEvent(
  actor: MeetingActor,
  meetingId: string,
  /** Runs in the transaction that unlinks it, if it was linked. */
  onUnlinked: (tx: DbTransaction) => Promise<void>
): Promise<void> {
  await db.transaction(async (tx) => {
    const [own] = await selectOwnMeeting(tx, actor, meetingId).for('update')
    if (!own) throw new MeetingNotFoundError()
    if (!own.calendarEvent) return
    await tx
      .update(meeting)
      .set({ ...titleWithoutEvent(own), calendarEvent: null, updatedAt: new Date() })
      .where(eq(meeting.id, meetingId))
    await tx.delete(meetingAttendee).where(eq(meetingAttendee.meetingId, meetingId))
    await onUnlinked(tx)
  })
}
