/**
 * HTTP client for Sim's meeting recorder routes, with the app session's own cookies. Sim's
 * contracts are the source of truth; answers are parsed defensively here, because `apps/desktop`
 * cannot import them.
 */
import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { parseRetryAfter } from '@sim/utils/retry'
import type { SpeechSession } from '@/shared/meeting-capture'

const REQUEST_TIMEOUT_MS = 15_000

/** A session's length when Sim does not give one. */
const SPEECH_SESSION_MS = 15 * 60_000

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
  const { id, title, capture, startedAt } = meeting
  return { id, title, capture, startedAt }
}

function parseSeqs(value: unknown): number[] | null {
  return Array.isArray(value) && value.every((seq) => Number.isInteger(seq)) ? value : null
}

/** Speech leaves this Mac for the provider's own servers only, whatever the answer says. */
function parseSpeechSession(body: unknown): SpeechSession | null {
  if (
    !isRecordLike(body) ||
    body.protocol !== 'elevenlabs-realtime' ||
    body.sampleRate !== 16_000 ||
    typeof body.url !== 'string' ||
    !URL.canParse(body.url)
  ) {
    return null
  }
  const { protocol, hostname } = new URL(body.url)
  if (protocol !== 'wss:' || !hostname.endsWith('.elevenlabs.io')) return null
  const maxDurationMs =
    typeof body.maxDurationMs === 'number' && body.maxDurationMs > 0
      ? body.maxDurationMs
      : SPEECH_SESSION_MS
  return { protocol: body.protocol, url: body.url, maxDurationMs }
}

export interface MeetingTarget {
  organizationId: string
  id: string
}

export interface MeetingClient {
  start(
    meeting: MeetingTarget,
    body: { title?: string; timeZone: string; deviceId: string; takeover: boolean }
  ): Promise<Recording & { active: boolean; ageMs: number }>
  append(
    meeting: MeetingTarget,
    lines: TranscriptLine[]
  ): Promise<{ accepted: number[]; reused: number[] }>
  label(meeting: MeetingTarget, speakers: SpeakerLabel[]): Promise<void>
  heartbeat(
    meeting: MeetingTarget,
    body: { capture: number; status: 'recording' | 'paused' }
  ): Promise<Recording>
  /** Ends it, and says whether it can still be resumed. */
  stop(meeting: MeetingTarget, capture: number): Promise<{ resumable: boolean }>
  readConsentReminder(organizationId: string): Promise<boolean>
  resume(meeting: MeetingTarget, body: { capture: number; deviceId: string }): Promise<Recording>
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
    async label(meeting, speakers) {
      await post(meeting.organizationId, path(meeting, 'segments'), { lines: [], speakers })
    },
    async heartbeat(meeting, body) {
      return understood(
        parseRecording(await post(meeting.organizationId, path(meeting, 'heartbeat'), body))
      )
    },
    async stop(meeting, capture) {
      const answer = await post(meeting.organizationId, path(meeting, 'stop'), { capture })
      const { resumable } = toRecord(answer)
      return understood(typeof resumable === 'boolean' ? { resumable } : null)
    },
    async readConsentReminder(organizationId) {
      const { policy } = toRecord(
        await read(await send('GET', organizationId, '/recording-policy'))
      )
      const { consentReminder } = toRecord(policy)
      return understood(typeof consentReminder === 'boolean' ? consentReminder : null)
    },
    async resume(meeting, body) {
      return understood(
        parseRecording(await post(meeting.organizationId, path(meeting, 'resume'), body))
      )
    },
    async openSpeechSession(meeting, body) {
      return understood(
        parseSpeechSession(
          await post(meeting.organizationId, path(meeting, 'speech-session'), body)
        )
      )
    },
  }
}
