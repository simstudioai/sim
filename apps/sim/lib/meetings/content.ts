import { db } from '@sim/db'
import {
  meeting,
  meetingAttendee,
  meetingNote,
  meetingSegment,
  meetingSummary,
  user,
} from '@sim/db/schema'
import { and, asc, desc, eq, gte, isNull, lte, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { type MeetingReader, readableMeetings, transcriptUnavailable } from '@/lib/meetings/access'
import {
  MEETING_IMPORT_SOURCE_NAMES,
  MEETING_LINE_OVERHEAD_BYTES,
  MEETING_TRANSCRIPT_READ_MAX_BYTES,
} from '@/lib/meetings/constants'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { lineColumns } from '@/lib/meetings/lines'
import { formatOffset } from '@/lib/meetings/offset'

/** Characters shown of what a person can write without limit. */
const SUMMARY_CHARACTERS = 100_000
const NOTES_CHARACTERS = 100_000
const INVITE_CHARACTERS = 20_000
const GIST_CHARACTERS = 2_000
const ATTENDEES = 200
const EARLIER_LEFT_OUT = '[Earlier lines are left out: the meeting is too long to show whole.]'
const LATER_LEFT_OUT = '[Later lines are left out: the meeting is too long to show whole.]'
const REST_LEFT_OUT = '[The rest is left out.]'
/** Lines per part of a transcript, so that all but the last part stay as they were when it grows. */
const LINES_PER_PART = 100

export type MeetingLine = Pick<
  typeof meetingSegment.$inferSelect,
  'seq' | 'capture' | 'kind' | 'track' | 'speakerLabel' | 'text' | 'startMs' | 'endMs'
>

/**
 * As many lines of a transcript as fit in one read, in order: those that follow line `from`, or the
 * newest. `total` says whether there are more.
 */
function transcriptLines(where: SQL | undefined, from: number | undefined) {
  const nearest = from === undefined ? desc(meetingSegment.seq) : asc(meetingSegment.seq)
  const measured = db
    .select({
      ...lineColumns,
      total: sql<number>`count(*) OVER ()`.mapWith(Number).as('total'),
      bytes:
        sql<number>`sum(octet_length(${meetingSegment.text}) + ${MEETING_LINE_OVERHEAD_BYTES}) OVER (ORDER BY ${nearest})`
          .mapWith(Number)
          .as('bytes'),
    })
    .from(meetingSegment)
    .innerJoin(meeting, eq(meeting.id, meetingSegment.meetingId))
    .where(and(where, from === undefined ? undefined : gte(meetingSegment.seq, from)))
    .as('measured')
  return db
    .select()
    .from(measured)
    .where(lte(measured.bytes, MEETING_TRANSCRIPT_READ_MAX_BYTES))
    .orderBy(asc(measured.seq))
}

/** The start of a text, saying when there is more. */
function leading(text: AnyPgColumn | SQL, characters: number): SQL<string | null> {
  return sql`CASE WHEN length(${text}) > ${characters} THEN left(${text}, ${characters}) || ${`\n${REST_LEFT_OUT}`} ELSE ${text} END`
}

/**
 * Everything about one meeting this reader may read now; notes and the invite only as its owner.
 * The transcript starts at line `fromLine`, or ends with its newest.
 */
export async function readMeetingContent(
  reader: MeetingReader,
  meetingId: string,
  fromLine?: number
) {
  const isOwner = eq(meeting.ownerUserId, reader.userId)
  const readable = and(eq(meeting.id, meetingId), readableMeetings(reader))
  const [[row], attendees, lines] = await Promise.all([
    db
      .select({
        id: meeting.id,
        title: meeting.title,
        status: meeting.status,
        importSource: meeting.importSource,
        startedAt: meeting.startedAt,
        updatedAt: meeting.updatedAt,
        timeZone: meeting.timeZone,
        ownerName: user.name,
        isOwner: sql<boolean>`${isOwner}`,
        transcriptUnavailable: transcriptUnavailable(reader),
        transcriptFullAtMs: meeting.transcriptFullAtMs,
        gist: leading(meetingSummary.gist, GIST_CHARACTERS),
        body: leading(meetingSummary.body, SUMMARY_CHARACTERS),
        notes: leading(meetingNote.content, NOTES_CHARACTERS),
        invite: leading(
          sql`CASE WHEN ${isOwner} THEN ${meeting.calendarEvent} ->> 'description' END`,
          INVITE_CHARACTERS
        ),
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
      .orderBy(asc(meetingAttendee.email))
      .limit(ATTENDEES),
    transcriptLines(and(readable, isNull(transcriptUnavailable(reader))), fromLine),
  ])
  if (!row) throw new MeetingNotFoundError()
  const isCut = (lines[0]?.total ?? 0) > lines.length
  const leftOut = isCut ? (fromLine === undefined ? 'earlier' : 'later') : null
  return { ...row, attendees, lines, leftOut } as const
}
export type MeetingContent = Awaited<ReturnType<typeof readMeetingContent>>

export function formatMeetingLine(line: Omit<MeetingLine, 'seq' | 'capture'>): string {
  const time = formatOffset(line.startMs)
  if (line.kind === 'gap') return `[${time} to ${formatOffset(line.endMs)}: audio lost]`
  const voice =
    line.track === 'me' ? 'Me' : line.speakerLabel ? `Others (${line.speakerLabel})` : 'Others'
  return `[${time}] ${voice}: ${line.text}`
}

/** A transcript as text, in parts of which all but the last stay the same as the meeting goes on. */
export function formatTranscript({
  lines,
  leftOut,
  transcriptFullAtMs,
}: Pick<MeetingContent, 'lines' | 'leftOut' | 'transcriptFullAtMs'>): string[] {
  const parts: string[] = []
  for (let start = 0; start < lines.length; start += LINES_PER_PART) {
    const part = lines.slice(start, start + LINES_PER_PART).map((line, index) => {
      const previous = lines[start + index - 1]
      const resumed = previous && previous.capture !== line.capture ? '[recording resumed]\n' : ''
      const opening = !previous && leftOut === 'earlier' ? `${EARLIER_LEFT_OUT}\n` : ''
      return opening + resumed + formatMeetingLine(line)
    })
    parts.push(part.join('\n'))
  }
  const ending =
    leftOut === 'later'
      ? LATER_LEFT_OUT
      : transcriptFullAtMs === null
        ? undefined
        : `[The transcript is full and ends at ${formatOffset(transcriptFullAtMs)}. What was said after that is not known.]`
  if (ending && parts.length) parts.push(`${parts.pop()}\n${ending}`)
  return parts
}

const TRANSCRIPT_UNAVAILABLE = {
  imported: 'None: the meeting was imported without one.',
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

/** The summary, or that an imported meeting has none: one recorded in Sim may still get its own. */
function summaryText({ gist, body, importSource }: MeetingContent): string | null {
  if (gist !== null) return `${gist}\n\n${body}`
  return importSource && 'None: the meeting was imported without one.'
}

/** A meeting's details, summary and, for its owner, notes and invite: all but the transcript. */
export function formatMeetingDetails(content: MeetingContent): string {
  const origin = content.importSource
    ? `Imported from ${MEETING_IMPORT_SOURCE_NAMES[content.importSource]} by`
    : 'Recorded by'
  const facts = [
    `Title: ${content.title}`,
    `Started: ${formatMeetingStart(content, 'short')} (${content.timeZone})`,
    `Status: ${STATUS[content.status]}`,
    `${origin}: ${content.ownerName}${content.isOwner ? ', the person asking' : ''}`,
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
    section('Summary', summaryText(content)),
    section("The person's private notes", content.notes),
    section('Calendar invite, seen only by the person', content.invite),
  ]
    .filter((part) => part !== undefined)
    .join('\n\n')
}
