/**
 * HTTP client for Sim's meeting recorder routes, with the app session's own cookies. Sim's
 * contracts are the source of truth; answers are parsed defensively here, because `apps/desktop`
 * cannot import them.
 */
import type { DesktopMeetingStart, DesktopMeetingTrack } from '@sim/desktop-bridge'
import { parseSpeechSession, SPEECH_PROTOCOLS, type SpeechSession } from '@sim/speech-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { parseRetryAfter } from '@sim/utils/retry'
import type { CallSurface } from '@/main/meetings/speaker-apps'

const REQUEST_TIMEOUT_MS = 15_000

const MAX_RETRY_AFTER_MS = 5 * 60_000

const CONFLICT_REASONS = [
  'recording_elsewhere',
  'stopped_elsewhere',
  'stopped',
  'not_recording',
  'superseded',
  'not_resumable',
] as const
type ConflictReason = (typeof CONFLICT_REASONS)[number]

/** A meeting as Sim has it while it is being recorded. */
interface Recording {
  id: string
  title: string
  capture: number
  startedAt: string
  /** The words speech-to-text should listen for, where Sim says. */
  keyterms?: string[]
}

export interface TranscriptLine {
  seq: number
  capture: number
  kind: 'speech' | 'gap'
  track: DesktopMeetingTrack
  text: string
  startMs: number
  endMs: number
}

/** Who spoke a line Sim has. */
export interface SpeakerLabel {
  seq: number
  label: string
}

/** What speech-to-text made out a speaker is called. */
export interface SpeakerName {
  label: string
  name: string
}

/** Where Sim asked a track's audio to be sent, signed for a while. */
export interface AudioUpload {
  track: DesktopMeetingTrack
  url: string
  headers: Record<string, string>
  expiresAt: string
}

/** How sending a track's audio went, for Sim. */
export type AudioReport = { capture: number; track: DesktopMeetingTrack } & (
  | {
      outcome: 'uploaded'
      durationMs: number
      bytes: number
      timeline: { fileMs: number; meetingMs: number }[]
    }
  | { outcome: 'unavailable' }
)

/**
 * What a recorder does before it starts, so the others in the call know: nothing, remind the person
 * recording to tell them, or post a notice in the call's chat.
 */
type CallNotice = 'off' | 'remind' | 'post'

/** What the organization says a recorder must do before it starts. */
export interface RecordingPolicy {
  callNotice: CallNotice
  /** Only a Sim that says so keeps audio after a meeting, to transcribe it again. */
  keepsAudio: boolean
}

/** The notice a policy asks for; a Sim from before `callNotice` says only whether to remind. */
function readCallNotice(callNotice: unknown, consentReminder: unknown): CallNotice | null {
  if (callNotice === 'off' || callNotice === 'remind' || callNotice === 'post') return callNotice
  if (typeof consentReminder !== 'boolean') return null
  return consentReminder ? 'remind' : 'off'
}

/**
 * Someone the meeting app showed speaking (`speaking`), or as the only other person in the call
 * (`roster`), from `startMs` to `endMs` in meeting time.
 */
export interface SpeakerTurn {
  kind: 'speaking' | 'roster'
  name: string
  startMs: number
  endMs: number
}

interface ActiveMeeting {
  id: string
  title: string
  startedAt: string
  onThisDevice: boolean
}

/**
 * - `unreachable`: no answer from Sim, whether nothing came back or something else answered.
 * - `unavailable`: Sim cannot do this now, as when meeting notes are off; nothing is lost yet.
 * - `failed`: Sim answered, and may answer differently later.
 * - `rate_limited`, `signed_out`, `out_of_usage`, `forbidden`, `gone`, `conflict`: as Sim said.
 */
export type MeetingRequestFailure =
  | 'unreachable'
  | 'unavailable'
  | 'failed'
  | 'rate_limited'
  | 'signed_out'
  | 'out_of_usage'
  | 'forbidden'
  | 'gone'
  | 'conflict'

const TRANSIENT: ReadonlySet<MeetingRequestFailure> = new Set([
  'unreachable',
  'unavailable',
  'failed',
  'rate_limited',
])

export class MeetingRequestError extends Error {
  constructor(
    readonly failure: MeetingRequestFailure,
    message: string,
    readonly detail: {
      reason?: ConflictReason
      activeMeeting?: ActiveMeeting
      retryAfterMs?: number | null
    } = {}
  ) {
    super(message)
    this.name = 'MeetingRequestError'
  }

  /** Worth sending again unchanged. */
  get transient(): boolean {
    return TRANSIENT.has(this.failure)
  }
}

const FAILURES: Record<number, MeetingRequestFailure> = {
  401: 'signed_out',
  402: 'out_of_usage',
  403: 'forbidden',
  404: 'gone',
  409: 'conflict',
  410: 'gone',
  429: 'rate_limited',
}

function parseActiveMeeting(value: unknown): ActiveMeeting | undefined {
  if (
    !isRecordLike(value) ||
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.startedAt !== 'string' ||
    typeof value.onThisDevice !== 'boolean'
  ) {
    return undefined
  }
  const { id, title, startedAt, onThisDevice } = value
  return { id, title, startedAt, onThisDevice }
}

/**
 * Reads a refusal. Only an answer that looks like Sim's own ends a recording: a proxy's error
 * page, or a Sim without these routes, has the same statuses but none of the meaning.
 */
async function refusal(response: Response): Promise<MeetingRequestError> {
  const body: unknown = await response.json().catch(() => null)
  if (!isRecordLike(body) || typeof body.error !== 'string') {
    return new MeetingRequestError('unreachable', `HTTP ${response.status}`)
  }
  const failure = FAILURES[response.status] ?? (response.status >= 500 ? 'unavailable' : 'failed')
  const reason = CONFLICT_REASONS.find((known) => known === body.reason)
  if (failure === 'conflict' && !reason) return new MeetingRequestError('failed', body.error)
  return new MeetingRequestError(failure, body.error, {
    reason,
    activeMeeting: parseActiveMeeting(body.activeMeeting),
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), MAX_RETRY_AFTER_MS),
  })
}

function parseRecording(body: unknown): Recording | null {
  const meeting = isRecordLike(body) ? body.meeting : null
  if (
    !isRecordLike(meeting) ||
    typeof meeting.id !== 'string' ||
    typeof meeting.title !== 'string' ||
    typeof meeting.capture !== 'number' ||
    typeof meeting.startedAt !== 'string'
  ) {
    return null
  }
  const { id, title, capture, startedAt, keyterms } = meeting
  const isTerm = (term: unknown): term is string => typeof term === 'string'
  const terms = Array.isArray(keyterms) && keyterms.every(isTerm) ? { keyterms } : {}
  return { id, title, capture, startedAt, ...terms }
}

function isTrack(value: unknown): value is DesktopMeetingTrack {
  return value === 'me' || value === 'others'
}

function parseUpload(value: unknown): AudioUpload | null {
  const { track, url, headers, expiresAt } = toRecord(value)
  if (!isTrack(track) || typeof url !== 'string' || typeof expiresAt !== 'string') return null
  if (!isRecordLike(headers)) return null
  const signed: Record<string, string> = {}
  for (const [name, signedValue] of Object.entries(headers)) {
    if (typeof signedValue !== 'string') return null
    signed[name] = signedValue
  }
  return { track, url, headers: signed, expiresAt }
}

/** The uploads a Stop's answer asks for; none from a Sim that wants no audio, or knows of none. */
function parseUploads(answer: unknown): AudioUpload[] {
  const { uploads } = toRecord(toRecord(answer).audio)
  if (!Array.isArray(uploads)) return []
  return uploads.flatMap((upload) => {
    const parsed = parseUpload(upload)
    return parsed ? [parsed] : []
  })
}

const countOrNull = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null

function parseSeqs(value: unknown): number[] | null {
  return Array.isArray(value) && value.every((seq) => Number.isInteger(seq)) ? value : null
}

export interface MeetingSummaryState {
  title: string
  /** `none` for a meeting too short to summarize. */
  status: 'waiting' | 'written' | 'failed' | 'none'
}

/** What a meeting's own page says of its summary. */
function parseSummaryState(body: unknown): MeetingSummaryState | null {
  const { title, status, summary } = toRecord(toRecord(body).meeting)
  if (typeof title !== 'string') return null
  switch (status) {
    // Sim may not have heard of the stop yet.
    case 'recording':
    case 'paused':
    case 'processing':
      return { title, status: 'waiting' }
    case 'failed':
      return { title, status: 'failed' }
    case 'ready':
      return { title, status: isRecordLike(summary) ? 'written' : 'none' }
    default:
      return null
  }
}

/** Names an event on one of the person's calendars. */
export interface CalendarEventReference {
  provider: 'google' | 'microsoft'
  calendarId: string
  eventId: string
}

/** A start, with the calendar event it was offered as, if it was. */
export type MeetingStart = DesktopMeetingStart & { calendarEvent?: CalendarEventReference }

/** A meeting on the person's calendar, with someone else in it, about to begin. */
export interface UpcomingEvent extends CalendarEventReference {
  title: string | null
  /** Milliseconds since the epoch. */
  startsAt: number
  endsAt: number
}

export interface UpcomingEvents {
  events: UpcomingEvent[]
  /** False while one of the person's calendars cannot be read, whose meetings are then missing. */
  complete: boolean
}

function parseUpcomingEvent(value: unknown): UpcomingEvent | null {
  const { provider, calendarId, eventId, title, startsAt, endsAt } = toRecord(value)
  const starts = typeof startsAt === 'string' ? Date.parse(startsAt) : Number.NaN
  const ends = typeof endsAt === 'string' ? Date.parse(endsAt) : Number.NaN
  if (
    (provider !== 'google' && provider !== 'microsoft') ||
    typeof calendarId !== 'string' ||
    typeof eventId !== 'string' ||
    (title !== null && typeof title !== 'string') ||
    !Number.isFinite(starts) ||
    !Number.isFinite(ends)
  ) {
    return null
  }
  return { provider, calendarId, eventId, title, startsAt: starts, endsAt: ends }
}

export interface MeetingTarget {
  organizationId: string
  id: string
}

/** The meeting's page in Sim. */
export const meetingRoute = ({ organizationId, id }: MeetingTarget) =>
  `/o/${encodeURIComponent(organizationId)}/meetings/${encodeURIComponent(id)}`

/** What a start and a resume both tell Sim. */
interface StartBody {
  deviceId: string
  /** Where the organization's notice was posted before it began, if it was. */
  callNoticePostedIn?: CallSurface
}

export interface MeetingClient {
  /** `calendarEvent`: the event it was offered as, for Sim to link it to. */
  start(
    meeting: MeetingTarget,
    body: StartBody & {
      timeZone: string
      takeover: boolean
      calendarEvent?: CalendarEventReference
    }
  ): Promise<Recording & { active: boolean; ageMs: number }>
  append(
    meeting: MeetingTarget,
    lines: TranscriptLine[]
  ): Promise<{ accepted: number[]; reused: number[] }>
  /** Says who spoke lines Sim has, what speakers are called, and who the meeting app showed. */
  label(
    meeting: MeetingTarget,
    labels: { speakers: SpeakerLabel[]; speakerNames: SpeakerName[]; speakerTurns: SpeakerTurn[] }
  ): Promise<void>
  heartbeat(
    meeting: MeetingTarget,
    body: { capture: number; status: 'recording' | 'paused' }
  ): Promise<Recording>
  /**
   * Ends it, and says whether it can still be resumed. `audio` names the tracks this Mac holds
   * audio of; the answer says where to send it, if Sim wants it.
   */
  stop(
    meeting: MeetingTarget,
    capture: number,
    audio?: { track: DesktopMeetingTrack; bytes: number }[]
  ): Promise<{ resumable: boolean; uploads: AudioUpload[] }>
  readRecordingPolicy(organizationId: string): Promise<RecordingPolicy>
  /** Tells Sim how sending a track's audio went. */
  reportAudio(meeting: MeetingTarget, body: AudioReport): Promise<void>
  /** How the summary of a meeting that stopped is coming along. */
  readSummaryState(meeting: MeetingTarget): Promise<MeetingSummaryState>
  /** The meetings on the person's calendar about to begin, soonest first. */
  listUpcomingEvents(organizationId: string): Promise<UpcomingEvents>
  /** Sim's next free line and speaker numbers come back too, once it has given out its own. */
  resume(
    meeting: MeetingTarget,
    body: StartBody & { capture: number }
  ): Promise<Recording & { nextSeq: number | null; nextSpeaker: number | null }>
  openSpeechSession(
    meeting: MeetingTarget,
    body: { track: DesktopMeetingTrack; capture: number }
  ): Promise<SpeechSession>
}

export function createMeetingClient(options: {
  origin: () => string
  fetch: (url: string, init: RequestInit) => Promise<Response>
}): MeetingClient {
  async function send(
    method: 'GET' | 'POST',
    organizationId: string,
    path: string,
    body?: Record<string, unknown>
  ): Promise<Response> {
    const base = `${options.origin()}/api/organizations/${encodeURIComponent(organizationId)}/meetings`
    let response: Response
    try {
      response = await options.fetch(`${base}${path}`, {
        method,
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new MeetingRequestError('unreachable', getErrorMessage(error))
    }
    if (!response.ok) throw await refusal(response)
    return response
  }

  const read = (response: Response): Promise<unknown> => response.json().catch(() => null)

  const post = async (organizationId: string, path: string, body: Record<string, unknown>) =>
    read(await send('POST', organizationId, path, body))

  const path = ({ id }: MeetingTarget, action: string) => `/${encodeURIComponent(id)}/${action}`

  function understood<T>(value: T | null): T {
    if (value === null) throw new MeetingRequestError('unreachable', 'Unexpected answer')
    return value
  }

  return {
    async start({ organizationId, id }, body) {
      const response = await send('POST', organizationId, '', { id, ...body })
      const answer = await read(response)
      const recording = understood(parseRecording(answer))
      // Both times are Sim's, so it does not matter what this Mac's clock says.
      const ageMs = Date.parse(response.headers.get('date') ?? '') - Date.parse(recording.startedAt)
      const status = isRecordLike(answer) && isRecordLike(answer.meeting) && answer.meeting.status
      return {
        ...recording,
        active: status === 'recording' || status === 'paused',
        ageMs: Math.max(0, ageMs || 0),
      }
    },
    async append(meeting, lines) {
      const answer = await post(meeting.organizationId, path(meeting, 'segments'), { lines })
      const body = toRecord(answer)
      return {
        accepted: understood(parseSeqs(body.accepted)),
        reused: understood(parseSeqs(body.reused)),
      }
    },
    async label(meeting, { speakers, speakerNames, speakerTurns }) {
      await post(meeting.organizationId, path(meeting, 'segments'), {
        lines: [],
        speakers,
        // Left out when there are none, as a Sim from before names or turns expects.
        ...(speakerNames.length > 0 ? { speakerNames } : {}),
        ...(speakerTurns.length > 0 ? { speakerTurns } : {}),
      })
    },
    async heartbeat(meeting, body) {
      return understood(
        parseRecording(await post(meeting.organizationId, path(meeting, 'heartbeat'), body))
      )
    },
    async stop(meeting, capture, audio = []) {
      const answer = await post(meeting.organizationId, path(meeting, 'stop'), {
        capture,
        // Left out when there is none, as a Sim from before audio expects.
        ...(audio.length > 0 ? { audio: { tracks: audio } } : {}),
      })
      const { resumable } = toRecord(answer)
      return understood(
        typeof resumable === 'boolean'
          ? { resumable, uploads: audio.length > 0 ? parseUploads(answer) : [] }
          : null
      )
    },
    async readRecordingPolicy(organizationId) {
      const { policy } = toRecord(
        await read(await send('GET', organizationId, '/recording-policy'))
      )
      const { callNotice, consentReminder, keepsAudio } = toRecord(policy)
      return {
        callNotice: understood(readCallNotice(callNotice, consentReminder)),
        keepsAudio: keepsAudio === true,
      }
    },
    async reportAudio(meeting, body) {
      await post(meeting.organizationId, path(meeting, 'audio'), body)
    },
    async readSummaryState({ organizationId, id }) {
      return understood(
        parseSummaryState(
          await read(await send('GET', organizationId, `/${encodeURIComponent(id)}`))
        )
      )
    },
    async listUpcomingEvents(organizationId) {
      const { events, complete } = toRecord(
        await read(await send('GET', organizationId, '/upcoming-events'))
      )
      return {
        events: understood(Array.isArray(events) ? events : null).flatMap((event) => {
          const parsed = parseUpcomingEvent(event)
          return parsed ? [parsed] : []
        }),
        complete: complete !== false,
      }
    },
    async resume(meeting, body) {
      const answer = await post(meeting.organizationId, path(meeting, 'resume'), { ...body })
      const { nextSeq, nextSpeaker } = toRecord(answer)
      return {
        ...understood(parseRecording(answer)),
        nextSeq: countOrNull(nextSeq),
        nextSpeaker: countOrNull(nextSpeaker),
      }
    },
    async openSpeechSession(meeting, body) {
      // Speech leaves this Mac for the provider's own servers only, whatever the answer says.
      return understood(
        parseSpeechSession(
          await post(meeting.organizationId, path(meeting, 'speech-session'), {
            ...body,
            protocols: SPEECH_PROTOCOLS,
          })
        )
      )
    },
  }
}
