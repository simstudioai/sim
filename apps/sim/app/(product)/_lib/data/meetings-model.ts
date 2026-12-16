import {
  type DesktopMeetingRecording,
  type DesktopMeetingTrack,
  type DesktopMeetingTranscriptEvent,
  describeRecording,
  MEETING_PHASES,
  type MeetingRemedy,
  type SimMeetingWindowApi,
} from '@sim/desktop-bridge'
import { formatOffset } from '@sim/utils/formatting'
import type { Meeting, MeetingListItem, TranscriptLine } from '@/lib/api/contracts/meetings'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { type SurfaceScope, surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { formatElapsed, formatInstantDate } from '@/app/(product)/_lib/shared/time'
import type { MeetingView } from '@/hooks/queries/meetings'

export type { Meeting, MeetingListItem, MeetingView }
/** A meeting this Mac is recording, or last recorded, as Sim Desktop reports it. */
export type MeetingRecording = DesktopMeetingRecording
/** What the floating meeting window Sim Desktop opens can call. */
export type MeetingWindowBridge = SimMeetingWindowApi

type MeetingStatus = Meeting['status']
export type MeetingTab = 'summary' | 'transcript' | 'ask'

/** Where the meetings list is, and a meeting's page, one of its tabs, and one of its lines. */
export function meetingPaths(scope: SurfaceScope, meetingId: string) {
  const meeting = surfaceHref(scope, `/meetings/${encodeURIComponent(meetingId)}`)
  return {
    list: surfaceHref(scope, '/meetings'),
    meeting,
    tab: (tab: MeetingTab) => `${meeting}?tab=${tab}`,
    line: (line: number) => `${meeting}?line=${line}`,
  }
}

/**
 * Whether an organization path (after `/o/<id>`) is the floating window Sim Desktop opens beside a
 * call it records: a meeting's page followed by `/live`.
 */
export function isMeetingWindowPath(surfacePath: string): boolean {
  return /^\/meetings\/[^/]+\/live$/.test(surfacePath)
}

export const MEETING_VIEWS: readonly { id: MeetingView; label: string }[] = [
  { id: 'mine', label: 'My meetings' },
  { id: 'shared', label: 'Shared with me' },
  { id: 'deleted', label: 'Recently deleted' },
]

/** A meeting's state as a reader names it, and the ink it reads in. */
export const MEETING_STATUS: Record<
  MeetingStatus,
  { label: string; intent: 'neutral' | 'info' | 'warning' | 'danger' }
> = {
  recording: { label: 'Recording', intent: 'danger' },
  paused: { label: 'Paused', intent: 'warning' },
  processing: { label: 'Summarizing', intent: 'info' },
  failed: { label: 'Summary failed', intent: 'danger' },
  ready: { label: 'Ready', intent: 'neutral' },
}

/** How long a meeting ran, `32m 10s`; null while it is still going. */
function meetingLength({
  startedAt,
  endedAt,
}: Pick<MeetingListItem, 'startedAt' | 'endedAt'>): string | null {
  return endedAt ? formatElapsed(Date.parse(endedAt) - Date.parse(startedAt)) : null
}

/** A list row's values, in the columns the list shows. */
export function meetingRowValues(meeting: MeetingListItem) {
  return {
    title: meeting.title,
    summary: meeting.gist,
    owner: meeting.owner.name,
    /** Only a meeting with something to wait for, or that went wrong, says so. */
    status: meeting.status === 'ready' ? null : MEETING_STATUS[meeting.status].label,
    date: formatInstantDate(meeting.startedAt),
    length: meetingLength(meeting),
    deleted: meeting.deletedAt && formatInstantDate(meeting.deletedAt),
  }
}

/** "Summarizing · Grace Okafor · Dec 8, 2026 · 32m 10s": what a meeting's page says under its title. */
export function describeMeeting(meeting: Meeting): string {
  return [
    meeting.status !== 'ready' && MEETING_STATUS[meeting.status].label,
    !meeting.isOwner && meeting.owner.name,
    formatInstantDate(meeting.startedAt),
    meetingLength(meeting),
  ]
    .filter(Boolean)
    .join(' · ')
}

/** The tab a meeting's page opens on: a line a link names is in the transcript. */
export function resolveMeetingTab(
  requested: MeetingTab | null,
  line: number | null,
  canAsk: boolean,
  /** A finished meeting too short to summarize, with words in its transcript. */
  opensOnTranscript: boolean
): MeetingTab {
  if (line !== null) return 'transcript'
  if (requested && (requested !== 'ask' || canAsk)) return requested
  return opensOnTranscript ? 'transcript' : 'summary'
}

/** The transcript line a link names, if it is a link to this meeting's page. */
export function linkedLine(href: string, meetingPath: string): number | null {
  if (!URL.canParse(href, getBaseUrl())) return null
  const base = new URL(getBaseUrl())
  const { origin, pathname, searchParams } = new URL(href, base)
  const line = searchParams.get('line')
  return origin === base.origin &&
    pathname === meetingPath &&
    line !== null &&
    /^\d{1,7}$/.test(line)
    ? Number(line)
    : null
}

export type TranscriptRow =
  | { kind: 'resumed'; key: string }
  | { kind: 'gap'; key: string; line: TranscriptLine }
  /** The transcript reached its size limit. */
  | { kind: 'full'; key: string; atMs: number }
  /** `speaker` is null when the same voice is still talking; `time` is where it was said. */
  | { kind: 'speech'; key: string; line: TranscriptLine; speaker: string | null; time: string }

/**
 * What the owner's microphone is called. To anyone else "Me" would mean themselves, and the owner's
 * bare name would claim they said everything a microphone in a room heard.
 */
export function microphoneName({ isOwner, owner }: Pick<Meeting, 'isOwner' | 'owner'>): string {
  if (isOwner) return 'Me'
  const firstName = owner.name.trim().split(/\s+/)[0] || 'Owner'
  return `${firstName}${/s$/i.test(firstName) ? "'" : "'s"} mic`
}

export function speakerName(
  { track, speakerLabel }: Pick<TranscriptLine, 'track' | 'speakerLabel'>,
  microphone: string
): string {
  return track === 'me' ? microphone : (speakerLabel ?? 'Others')
}

export function lineKey(seq: number): string {
  return `line-${seq}`
}

/** What a divider row in the transcript says. */
export function dividerText(row: Exclude<TranscriptRow, { kind: 'speech' }>): string {
  switch (row.kind) {
    case 'resumed':
      return 'Resumed'
    case 'gap':
      return `Not transcribed, ${formatOffset(row.line.startMs)} to ${formatOffset(row.line.endMs)}`
    case 'full':
      return `Transcript full, not kept after ${formatOffset(row.atMs)}`
  }
}

/**
 * The whole transcript as it is read, with where it was resumed, who is speaking, and where it
 * stopped being kept.
 */
export function transcriptRows(
  lines: readonly TranscriptLine[],
  microphone: string,
  fullAtMs: number | null
): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let capture = lines[0]?.capture ?? 0
  let speaking: string | null = null
  for (const line of lines) {
    // A line from before the meeting resumed can be uploaded, and so numbered, after it did.
    if (line.capture > capture) {
      rows.push({ kind: 'resumed', key: `resumed-${line.capture}` })
      capture = line.capture
      speaking = null
    }
    const key = lineKey(line.seq)
    if (line.kind === 'gap') {
      rows.push({ kind: 'gap', key, line })
      speaking = null
      continue
    }
    const speaker = speakerName(line, microphone)
    rows.push({
      kind: 'speech',
      key,
      line,
      speaker: speaker === speaking ? null : speaker,
      time: formatOffset(line.startMs),
    })
    speaking = speaker
  }
  if (fullAtMs !== null) rows.push({ kind: 'full', key: 'full', atMs: fullAtMs })
  return rows
}

/** Only the lines with every word of the search. */
export function matchingRows(
  lines: readonly TranscriptLine[],
  microphone: string,
  search: string
): TranscriptRow[] {
  const terms = search.toLowerCase().split(/\s+/)
  return lines.flatMap((line) => {
    const text = line.text.toLowerCase()
    return line.kind === 'speech' && terms.every((term) => text.includes(term))
      ? [
          {
            kind: 'speech' as const,
            key: lineKey(line.seq),
            line,
            speaker: speakerName(line, microphone),
            time: formatOffset(line.startMs),
          },
        ]
      : []
  })
}

/** The transcript as plain text, for copying. */
export function transcriptText(
  lines: readonly TranscriptLine[],
  microphone: string,
  fullAtMs: number | null
): string {
  const text = lines.map((line) =>
    line.kind === 'gap'
      ? `[${formatOffset(line.startMs)}] (not transcribed)`
      : `[${formatOffset(line.startMs)}] ${speakerName(line, microphone)}: ${line.text}`
  )
  if (fullAtMs !== null) text.push(`[${formatOffset(fullAtMs)}] (transcript full)`)
  return text.join('\n')
}

/** What this Mac's recorder has said since the page opened. */
export interface LiveTranscript {
  lines: ReadonlyMap<number, TranscriptLine>
  /** Who spoke each line; a name can arrive before this page has its line. */
  speakers: ReadonlyMap<number, string>
  /** What is being said right now, on each track. */
  partials: Readonly<Partial<Record<DesktopMeetingTrack, string>>>
}

export const NOTHING_HEARD: LiveTranscript = {
  lines: new Map(),
  speakers: new Map(),
  partials: {},
}

export const TRACKS: readonly DesktopMeetingTrack[] = ['me', 'others']

export function hear(heard: LiveTranscript, event: DesktopMeetingTranscriptEvent): LiveTranscript {
  switch (event.type) {
    case 'partial':
      return { ...heard, partials: { ...heard.partials, [event.track]: event.text } }
    case 'speaker':
      return { ...heard, speakers: new Map(heard.speakers).set(event.seq, event.speakerLabel) }
    case 'line': {
      const { seq, capture, kind, track, text, startMs, endMs, replacesSeq } = event
      const line = { seq, capture, kind, track, speakerLabel: null, text, startMs, endMs }
      const lines = new Map(heard.lines).set(seq, line)
      if (replacesSeq === undefined) {
        // A settled line replaces its track's in-progress text.
        return { ...heard, lines, partials: { ...heard.partials, [track]: undefined } }
      }
      const speakers = new Map(heard.speakers)
      lines.delete(replacesSeq)
      speakers.delete(replacesSeq)
      return { ...heard, lines, speakers }
    }
  }
}

/**
 * The transcript as Sim stores it, with what was heard since. Where both have a line Sim's is the
 * true one: the recorder gives its line another number when that one turns out to be taken.
 */
export function withHeard(
  stored: readonly TranscriptLine[],
  { lines, speakers }: Pick<LiveTranscript, 'lines' | 'speakers'>
): readonly TranscriptLine[] {
  if (lines.size === 0 && speakers.size === 0) return stored
  const merged = new Map(lines)
  for (const line of stored) merged.set(line.seq, line)
  return [...merged.values()]
    .map((line) => {
      const heard = lines.get(line.seq)
      if (heard && heard.text !== line.text) return line
      const speakerLabel = speakers.get(line.seq) ?? line.speakerLabel
      return speakerLabel === line.speakerLabel ? line : { ...line, speakerLabel }
    })
    .sort((a, b) => a.seq - b.seq)
}

/** Why a reader cannot open a transcript. */
export const TRANSCRIPT_UNAVAILABLE: Record<
  NonNullable<Meeting['transcriptUnavailable']>,
  string
> = {
  sharing_off: 'Your organization doesn’t share transcripts',
  retention: 'This transcript has been deleted',
}

/** What the person can do here about what a recording has to say. */
type RecordingRemedy = Exclude<MeetingRemedy, { type: 'sign-in' }>

/** How a recording's phase reads: the same label, intent and elapsed time as Sim Desktop's pill. */
export function recordingPhase(recording: DesktopMeetingRecording) {
  return MEETING_PHASES[recording.phase]
}

/** The one thing most worth telling about a recording, if there is any. */
export function recordingMessage(
  recording: DesktopMeetingRecording
): { text: string; remedy?: RecordingRemedy } | null {
  const message = describeRecording(recording)
  if (!message) return null
  const { text, remedy } = message
  // Signing in is the app's own to offer: this page is only there for someone signed in.
  return remedy && remedy.type !== 'sign-in' ? { text, remedy } : { text }
}

/** Why a page without a recorder cannot record. */
export const NO_RECORDER = {
  browser: 'Meetings are recorded in Sim Desktop for Mac',
  not_a_mac: 'Meetings can only be recorded on a Mac',
  old_macos: 'Meeting notes need macOS 14.2 or later',
  old_app: 'Update Sim Desktop to record meetings',
} as const
