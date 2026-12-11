import { db } from '@sim/db'
import {
  meeting,
  meetingAttendee,
  meetingNote,
  meetingSegment,
  meetingSummary,
  user,
} from '@sim/db/schema'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { type MeetingReader, readableMeetings, transcriptUnavailable } from '@/lib/meetings/access'
import { MeetingNotFoundError } from '@/lib/meetings/errors'

/** Lines read for one meeting at most, far past what three hours of talk holds. */
const MAX_LINES = 20_000
/** Lines per part of a transcript, so that all but the last part stay as they were when it grows. */
const LINES_PER_PART = 100

const lineColumns = {
  seq: meetingSegment.seq,
  capture: meetingSegment.capture,
  kind: meetingSegment.kind,
  track: meetingSegment.track,
  speakerLabel: meetingSegment.speakerLabel,
  text: meetingSegment.text,
  startMs: meetingSegment.startMs,
  endMs: meetingSegment.endMs,
}
export type MeetingLine = Pick<typeof meetingSegment.$inferSelect, keyof typeof lineColumns>

/** Everything about one meeting this reader may read now; notes and the invite only as its owner. */
export async function readMeetingContent(reader: MeetingReader, meetingId: string) {
  const isOwner = eq(meeting.ownerUserId, reader.userId)
  const readable = and(eq(meeting.id, meetingId), readableMeetings(reader))
  const [[row], attendees, lines] = await Promise.all([
    db
      .select({
        id: meeting.id,
        title: meeting.title,
        status: meeting.status,
        startedAt: meeting.startedAt,
        updatedAt: meeting.updatedAt,
        timeZone: meeting.timeZone,
        ownerName: user.name,
        isOwner: sql<boolean>`${isOwner}`,
        transcriptUnavailable: transcriptUnavailable(reader),
        gist: meetingSummary.gist,
        body: meetingSummary.body,
        notes: meetingNote.content,
        invite: sql<
          string | null
        >`CASE WHEN ${isOwner} THEN ${meeting.calendarEvent} ->> 'description' END`,
      })
      .from(meeting)
      .innerJoin(user, eq(user.id, meeting.ownerUserId))
      .leftJoin(meetingSummary, eq(meetingSummary.meetingId, meeting.id))
      .leftJoin(meetingNote, and(eq(meetingNote.meetingId, meeting.id), isOwner))
      .where(readable),
    db
      .select({ name: meetingAttendee.name, email: meetingAttendee.email })
      .from(meetingAttendee)
      .innerJoin(meeting, eq(meeting.id, meetingAttendee.meetingId))
      .where(readable)
      .orderBy(asc(meetingAttendee.email)),
    db
      .select(lineColumns)
      .from(meetingSegment)
      .innerJoin(meeting, eq(meeting.id, meetingSegment.meetingId))
      .where(
        and(
          eq(meetingSegment.meetingId, meetingId),
          readable,
          isNull(transcriptUnavailable(reader))
        )
      )
      .orderBy(asc(meetingSegment.seq))
      .limit(MAX_LINES),
  ])
  if (!row) throw new MeetingNotFoundError()
  return { ...row, attendees, lines }
}
export type MeetingContent = Awaited<ReturnType<typeof readMeetingContent>>

const twoDigits = (value: number) => String(value).padStart(2, '0')

/** `1:02:03`, or `2:03` within the first hour. */
function meetingOffset(ms: number): string {
  const seconds = Math.floor(ms / 1_000)
  const hours = Math.floor(seconds / 3_600)
  const minutes = Math.floor(seconds / 60) % 60
  const rest = twoDigits(seconds % 60)
  return hours ? `${hours}:${twoDigits(minutes)}:${rest}` : `${minutes}:${rest}`
}

export function formatMeetingLine(line: Omit<MeetingLine, 'seq' | 'capture'>): string {
  const time = meetingOffset(line.startMs)
  if (line.kind === 'gap') return `[${time} to ${meetingOffset(line.endMs)}: audio lost]`
  const voice =
    line.track === 'me' ? 'Me' : line.speakerLabel ? `Others (${line.speakerLabel})` : 'Others'
  return `[${time}] ${voice}: ${line.text}`
}

/** A transcript as text, in parts of which all but the last stay the same as the meeting goes on. */
export function formatTranscript(lines: readonly MeetingLine[]): string[] {
  const parts: string[] = []
  for (let start = 0; start < lines.length; start += LINES_PER_PART) {
    const part = lines.slice(start, start + LINES_PER_PART).map((line, index) => {
      const previous = lines[start + index - 1]
      const resumed = previous && previous.capture !== line.capture ? '[recording resumed]\n' : ''
      return resumed + formatMeetingLine(line)
    })
    parts.push(part.join('\n'))
  }
  return parts
}

const TRANSCRIPT_UNAVAILABLE = {
  sharing_off: 'Not available: the organization has turned off sharing transcripts.',
  retention: "Not available: deleted under the organization's retention policy.",
} as const

const STATUS = {
  recording: 'being recorded now; the transcript goes on as people speak',
  paused: 'recording paused',
  processing: 'ended; the summary is being written',
  ready: 'ended',
  failed: 'ended; the summary could not be written',
} as const satisfies Record<MeetingContent['status'], string>

/** The start of a meeting on its owner's clock. */
export function formatMeetingStart(
  { startedAt, timeZone }: Pick<MeetingContent, 'startedAt' | 'timeZone'>,
  timeStyle?: 'short'
): string {
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: timeStyle ? 'full' : 'medium',
    timeStyle,
    timeZone,
  }).format(startedAt)
}

/** Why the transcript is missing, or undefined when its lines are all there is to say. */
function transcriptNotice(
  content: Pick<MeetingContent, 'transcriptUnavailable' | 'lines'>
): string | undefined {
  if (content.transcriptUnavailable) return TRANSCRIPT_UNAVAILABLE[content.transcriptUnavailable]
  return content.lines.length ? undefined : 'Nothing has been transcribed.'
}

const section = (title: string, text: string | null | undefined) =>
  text?.trim() ? `# ${title}\n${text.trim()}` : undefined

/** A meeting's details, summary and, for its owner, notes and invite: all but the transcript. */
export function formatMeetingDetails(content: MeetingContent): string {
  const facts = [
    `Title: ${content.title}`,
    `Started: ${formatMeetingStart(content, 'short')} (${content.timeZone})`,
    `Status: ${STATUS[content.status]}`,
    `Recorded by: ${content.ownerName}${content.isOwner ? ', the person asking' : ''}`,
    ...(content.attendees.length
      ? [
          `Invited: ${content.attendees
            .map(({ name, email }) => (name ? `${name} <${email}>` : email))
            .join(', ')}`,
        ]
      : []),
  ]
  const notice = transcriptNotice(content)
  return [
    section('Meeting', facts.join('\n')),
    section('Transcript', notice),
    section('Summary', content.gist === null ? null : `${content.gist}\n\n${content.body}`),
    section("The person's private notes", content.notes),
    section('Calendar invite, seen only by the person', content.invite),
  ]
    .filter((part) => part !== undefined)
    .join('\n\n')
}
