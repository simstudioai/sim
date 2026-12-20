import { db } from '@sim/db'
import { meeting, meetingAttendee } from '@sim/db/schema'
import { asc, desc, eq, type SQL } from 'drizzle-orm'
import { MEETING_ATTENDEES_MAX } from '@/lib/meetings/constants'

/** The people invited to the meeting that `where` picks, its organizer first. */
export function selectAttendees(where: SQL | undefined) {
  return db
    .select({
      email: meetingAttendee.email,
      name: meetingAttendee.name,
      isOrganizer: meetingAttendee.isOrganizer,
    })
    .from(meetingAttendee)
    .innerJoin(meeting, eq(meeting.id, meetingAttendee.meetingId))
    .where(where)
    .orderBy(desc(meetingAttendee.isOrganizer), asc(meetingAttendee.email))
    .limit(MEETING_ATTENDEES_MAX)
}
