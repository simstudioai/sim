import { db } from '@sim/db'
import { meeting, meetingAttendee } from '@sim/db/schema'
import { and, asc, eq } from 'drizzle-orm'
import { type MeetingActor, readableMeetings } from '@/lib/meetings/access'
import { MEETING_ATTENDEES_MAX } from '@/lib/meetings/constants'

/** The people on a meeting's calendar event, for anyone who may open the meeting. */
export function listAttendees(reader: MeetingActor, meetingId: string) {
  return db
    .select({ name: meetingAttendee.name, email: meetingAttendee.email })
    .from(meetingAttendee)
    .innerJoin(meeting, eq(meeting.id, meetingAttendee.meetingId))
    .where(and(eq(meeting.id, meetingId), readableMeetings(reader)))
    .orderBy(asc(meetingAttendee.email))
    .limit(MEETING_ATTENDEES_MAX)
}
