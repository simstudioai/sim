import {
  type DesktopMeetingActionResult,
  type DesktopMeetingNotice,
  type DesktopMeetingRecording,
  type DesktopMeetingRefusal,
  type DesktopMeetingTrack,
  type DesktopMeetingTranscriptEvent,
  isLivePhase,
} from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import type { SpeechSession } from '@sim/speech-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { omit } from '@sim/utils/object'
import { AudioUploader, type PutAudio } from '@/main/meetings/audio-uploader'
import type { AudioVault } from '@/main/meetings/audio-vault'
import {
  type MeetingClient,
  MeetingRequestError,
  type MeetingRequestFailure,
  type MeetingStart,
  type MeetingTarget,
  type SpeakerTurn,
} from '@/main/meetings/client'
import type { MeetingOutbox, OutboxMeeting } from '@/main/meetings/outbox'
import type { CallSurface } from '@/main/meetings/speaker-apps'
import { cleanName } from '@/main/meetings/speaker-turns'
import { MeetingUploader } from '@/main/meetings/uploader'
import { type CaptureEvent, MEETING_TRACKS, type NoSpeechSession } from '@/shared/meeting-capture'
import { MeetingClock } from '@/shared/meeting-clock'

const logger = createLogger('MeetingRecorder')

const MINUTE_MS = 60_000
/** A meeting spans at most this long from its first start, pauses and resumes included. */
const MAX_DURATION_MS = 180 * MINUTE_MS
const STOPPING_SOON_MS = MAX_DURATION_MS - 10 * MINUTE_MS
/** How long the "Still recording" prompt waits for an answer. */
const ANSWER_MS = 2 * MINUTE_MS
/** How long Sim lets a stopped meeting be resumed. */
const RESUME_WINDOW_MS = 30 * MINUTE_MS
/** A Mac asleep this long was not just closed for a moment. */
const LONG_SLEEP_MS = 10 * MINUTE_MS
/** The most sound the recorder page holds that has yet to become lines. */
const HELD_SOUND_MS = 30_000

const HEARTBEAT_MS = 30_000
/** How often who the meeting app showed speaking goes to Sim, which names from all of it each time. */
const SPEAKER_TURNS_MS = 30_000
const TICK_MS = 5_000
const START_ATTEMPTS = 3
const FLUSH_MS = 1_000
const START_RETRY_MS = 1_000

const FAILED_TO_START: Record<MeetingRequestFailure, DesktopMeetingRefusal> = {
  unreachable: 'offline',
  unavailable: 'failed',
  failed: 'failed',
  rate_limited: 'rate_limited',
  signed_out: 'signed_out',
  out_of_usage: 'out_of_usage',
  forbidden: 'access_removed',
  gone: 'failed',
  conflict: 'failed',
}

/** How a recording begins, as the organization says and as the person was asked. */
export interface StartOptions {
  /** The organization has its meetings transcribed again after Stop. */
  keepAudio?: boolean
  /** Where the organization's notice was posted, just before. */
  callNoticePostedIn?: CallSurface
}

/** Hears the meeting. The way it captures sound is its own business. */
export interface MeetingCapture {
  /** `keepAudio`: also encode what is heard, for the audio Sim transcribes again after Stop. */
  start(elapsedMs: number, keepAudio: boolean): void
  /** Has what is being said right now reported. */
  flush(): Promise<void>
  /** Stops hearing, as {@link halt} does, but may well start again in a moment. */
  pause(): Promise<void>
  /** Stops hearing, once what was still being said has been reported. */
  halt(): Promise<void>
  /** Stops hearing at once. */
  abort(): void
  retry(track: DesktopMeetingTrack): void
  /** Hears the person through another microphone from now on; null is the Mac's default. */
  switchMicrophone(microphone: string | null): void
  /** Has speech-to-text listen for these words from now on. */
  updateKeyterms(terms: readonly string[]): void
}

interface RecorderDeps {
  client: MeetingClient
  outbox: MeetingOutbox
  capture: MeetingCapture
  /** Where a meeting's audio waits until Sim has it, and how it is sent. */
  audio: { vault: AudioVault; put: PutAudio }
  deviceId: string
  /** Whether the person really is signed out, when Sim says so. */
  isSignedOut(): Promise<boolean>
  onState(recording: DesktopMeetingRecording | null): void
  /** Sim has all of a meeting that is over, which need not be the one last recorded. */
  onSettled(meeting: MeetingTarget): void
  onTranscript(event: DesktopMeetingTranscriptEvent): void
  /** Who the meeting app showed speaking since the last take; `final` ends those still open. */
  takeSpeakerTurns(meetingId: string, final: boolean): SpeakerTurn[]
}

interface Meeting {
  organizationId: string
  id: string
  title: string
  startedAt: string
  capture: number
  phase: DesktopMeetingRecording['phase']
  clock: MeetingClock
  /** How long it had gone on when it was stopped. */
  stoppedAtMs: number | null
  tracks: DesktopMeetingRecording['tracks']
  notice: DesktopMeetingNotice | null
  prompt: DesktopMeetingRecording['prompt']
  /** The "Still recording" prompt nobody has answered yet. */
  asking: { askedAtMs: number; stopsAt: number } | null
  /** The person said to keep recording, so is not asked again. */
  keeps: boolean
  /** How a stopped meeting can go on, and until when. */
  resumable: { until: number; nextSeq: number; nextSpeaker: number } | null
  lastCrashAt: number | null
  /** Until when each track's sound has become lines, in meeting time. */
  heardUntilMs: Record<DesktopMeetingTrack, number>
  seqByRef: Map<string, number>
  /** The number given to each person each speech-to-text session tells apart. */
  speakers: Map<string, number>
  /** Who spoke each line, by that number. */
  speakerBySeq: Map<number, number>
  /** What each person a speech-to-text session tells apart is called, as it last said. */
  names: Map<string, string>
  /** The name last kept for each number. */
  nameByNumber: Map<number, string>
  /** Whether its audio is kept until Sim has it, as the organization said before it started. */
  keepsAudio: boolean
}

const OPENING: DesktopMeetingRecording['tracks'] = { me: 'starting', others: 'starting' }

function connectionAfter({ failure }: MeetingRequestError): 'failing' | 'offline' {
  return failure === 'unreachable' ? 'offline' : 'failing'
}

function refuse(error: MeetingRequestError): DesktopMeetingActionResult {
  const { reason, activeMeeting } = error.detail
  if (reason === 'recording_elsewhere') return { ok: false, reason, activeMeeting }
  if (reason === 'not_resumable') return { ok: false, reason }
  return { ok: false, reason: FAILED_TO_START[error.failure] }
}

/**
 * Records one person's meetings: at most one at a time, for the account that is signed in. It
 * follows what Sim says about the meeting, and hands every line to the outbox, which outlives it.
 */
export class MeetingRecorder {
  private meeting: Meeting | null = null
  /** A start or resume under way, which Sim has yet to answer. */
  private opening: Promise<DesktopMeetingActionResult> | null = null
  /** Sim answered as it should, answered that it cannot, or did not answer. */
  private connection: 'online' | 'failing' | 'offline' = 'online'
  private asleepSince: number | null = null
  /** Aborted once the account is let go of; an upload under way stops with it. */
  private readonly disposal = new AbortController()
  private beating: Promise<void> = Promise.resolve()
  /** The last recording being heard out, which must be over before another is heard. */
  private ending: Promise<void> = Promise.resolve()
  /** The session is over; its account starts again, with another recorder, once it is back. */
  private signedOut = false
  private heartbeatTimer: NodeJS.Timeout | null = null
  private tickTimer: NodeJS.Timeout | null = null
  /** A start Sim may have accepted without this Mac hearing so; sent again under the same id. */
  private unansweredStart: { organizationId: string; id: string; at: number } | null = null
  /** Why each track was last refused a speech-to-text session, until it is given one. */
  private readonly sessionRefusals = new Map<DesktopMeetingTrack, string>()
  /** Why each track's last session never became ready, until one does. */
  private readonly sessionFailures = new Map<DesktopMeetingTrack, string>()
  /** When who the meeting app showed speaking was last kept to send. */
  private turnsTakenAt = 0
  private readonly uploader: MeetingUploader
  private readonly audioUploader: AudioUploader

  constructor(private readonly deps: RecorderDeps) {
    const { vault, put } = deps.audio
    this.audioUploader = new AudioUploader({
      vault,
      report: (meeting, body) => deps.client.reportAudio(meeting, body),
      put,
      disposal: this.disposal.signal,
    })
    this.uploader = new MeetingUploader({
      client: deps.client,
      outbox: deps.outbox,
      audioOf: ({ id, capture }) => vault.tracksFor({ meetingId: id, capture }),
      onAudio: (meeting, capture, uploads) => {
        const done =
          uploads.length > 0
            ? this.audioUploader.upload(meeting, capture, uploads)
            : vault.discard(meeting.id, capture)
        void done.catch((error: unknown) =>
          logger.error('Could not put away meeting audio', { error: getErrorMessage(error) })
        )
      },
      onRefused: (error, { meetingId, request, seqs }) =>
        this.handleRefusal(error, meetingId, request, seqs),
      onRenumbered: (meetingId, renumbered) => {
        if (this.meeting?.id !== meetingId) return
        for (const [ref, seq] of this.meeting.seqByRef) {
          this.meeting.seqByRef.set(ref, renumbered.get(seq) ?? seq)
        }
        for (const [seq, renumberedTo] of renumbered) {
          const number = this.meeting.speakerBySeq.get(seq)
          if (number === undefined) continue
          this.meeting.speakerBySeq.delete(seq)
          this.meeting.speakerBySeq.set(renumberedTo, number)
        }
        this.tellRenumbered(meetingId, renumbered)
      },
      onPass: (error) => {
        this.connection = error ? connectionAfter(error) : 'online'
        this.changed()
      },
      onSettled: (meeting, resumable) => this.settled(meeting, resumable),
    })
  }

  /** Sends what an earlier run left behind. */
  restore(): void {
    void this.uploader.sendNow()
  }

  state(): DesktopMeetingRecording | null {
    const { meeting } = this
    if (!meeting) return null
    const { phase, resumable } = meeting
    return {
      organizationId: meeting.organizationId,
      meetingId: meeting.id,
      title: meeting.title,
      phase,
      startedAt: meeting.startedAt,
      elapsedMs: Math.round(meeting.stoppedAtMs ?? meeting.clock.now()),
      capture: meeting.capture,
      tracks: { ...meeting.tracks },
      connection: this.connection === 'online' ? 'online' : 'reconnecting',
      unsentLines: this.deps.outbox.get(meeting.id)?.lines.length ?? 0,
      cannotSave: this.deps.outbox.cannotSave(),
      notice: meeting.notice,
      prompt: meeting.prompt,
      resumableUntil:
        phase === 'stopped' && resumable ? new Date(resumable.until).toISOString() : null,
    }
  }

  /** Whether Sim no longer takes anything from it, as its session is over. */
  isSignedOut(): boolean {
    return this.signedOut
  }

  isRecording(): boolean {
    return this.live() !== null
  }

  /** The meeting being heard now, and how far in it is; null while paused or not recording. */
  hearing(): { meetingId: string; ms: number } | null {
    const meeting = this.live()
    return meeting?.phase === 'recording'
      ? { meetingId: meeting.id, ms: meeting.clock.now() }
      : null
  }

  async start(
    input: MeetingStart,
    options: StartOptions = {}
  ): Promise<DesktopMeetingActionResult> {
    return this.begin(() => this.startMeeting(input, options))
  }

  pause(notice: DesktopMeetingNotice | null = null): void {
    const meeting = this.live()
    if (meeting?.phase !== 'recording') return
    meeting.phase = 'paused'
    meeting.notice = notice
    void this.deps.capture.pause()
    this.beat()
    this.changed()
  }

  /**
   * Goes on after a pause, or after a Stop if that is still allowed; `options` are for the capture
   * a Stop's resume begins, as the organization says now.
   */
  async resume(options: StartOptions = {}): Promise<DesktopMeetingActionResult> {
    const { meeting } = this
    if (meeting?.phase === 'paused') {
      meeting.phase = 'recording'
      meeting.notice = null
      this.beat()
      this.hear(meeting)
      return { ok: true }
    }
    if (meeting?.phase === 'recording') return { ok: false, reason: 'already_recording' }
    if (meeting?.phase !== 'stopped' || !meeting.resumable) {
      return { ok: false, reason: 'not_resumable' }
    }
    return this.begin(() => this.resumeMeeting(meeting, options))
  }

  /** Ends the recording; its lines, and then the Stop itself, follow as Sim can be reached. */
  async stop(notice: DesktopMeetingNotice | null = null): Promise<void> {
    if (this.opening) await this.opening.catch(() => {})
    await this.finish('stopping', notice)
  }

  /** Asks whether to go on, now that the call seems to be over, and stops without an answer. */
  askStillRecording(): void {
    const meeting = this.live()
    if (!meeting || meeting.asking || meeting.keeps) return
    const stopsAt = performance.now() + ANSWER_MS
    meeting.asking = { askedAtMs: meeting.clock.now(), stopsAt }
    this.updatePrompt(meeting)
  }

  /** The call is not over after all. */
  callWentOn(): void {
    const { meeting } = this
    if (!meeting?.asking) return
    meeting.asking = null
    this.updatePrompt(meeting)
  }

  keepRecording(): void {
    const meeting = this.live()
    if (!meeting?.asking) return
    meeting.asking = null
    meeting.keeps = true
    this.updatePrompt(meeting)
  }

  retryTrack(track: DesktopMeetingTrack): void {
    const { meeting } = this
    const status = meeting?.tracks[track]
    if (meeting?.phase !== 'recording' || (status !== 'failed' && status !== 'untranscribed'))
      return
    meeting.tracks[track] = 'starting'
    this.deps.capture.retry(track)
    this.changed()
  }

  /** Has Sim store what is being said right now, as far as that takes no more than a second. */
  async flush(): Promise<void> {
    if (this.meeting?.phase !== 'recording') return
    const stored = this.deps.capture.flush().then(() => this.uploader.sendNow())
    await Promise.race([stored, sleep(FLUSH_MS)])
  }

  /** The Mac is about to sleep. Whoever wakes it has not asked for it to listen. */
  suspend(): void {
    this.asleepSince ??= Date.now()
    this.meeting?.clock.suspend()
    this.pause('sleep_paused')
  }

  /** The Mac is awake again. */
  wake(): void {
    const asleepMs = this.asleepSince === null ? 0 : Date.now() - this.asleepSince
    this.asleepSince = null
    this.meeting?.clock.resume()
    if (asleepMs >= LONG_SLEEP_MS) {
      void this.stop('sleep_stopped')
    } else {
      const { meeting } = this
      // Nobody could have answered meanwhile.
      if (meeting?.asking) meeting.asking.stopsAt = performance.now() + ANSWER_MS
      this.tick()
      if (this.live()) this.beat()
    }
    void this.uploader.sendNow()
  }

  /** Lets go of the account at once. What the outbox holds is for the caller to keep or delete. */
  dispose(): void {
    this.disposal.abort()
    this.stopTimers()
    this.uploader.dispose()
    this.deps.capture.abort()
    void this.deps.audio.vault.discardAll()
    this.meeting = null
    this.deps.onState(null)
  }

  /** What the recorder page hears. */
  heard(event: CaptureEvent): void {
    const { meeting } = this
    if (!meeting || this.disposed) return
    const meetingId = meeting.id
    const target = { meetingId, capture: meeting.capture }
    switch (event.type) {
      case 'audio':
        if (meeting.keepsAudio) this.deps.audio.vault.packet(target, event)
        break
      case 'audio-span':
        if (meeting.keepsAudio) this.deps.audio.vault.span(target, event)
        break
      case 'audio-failed':
        this.deps.audio.vault.fail(target, event.track, event.reason)
        break
      case 'line': {
        const { ref, ...line } = event.line
        const numbered = this.deps.outbox.addLine(meetingId, line)
        if (!numbered) return
        if (ref) meeting.seqByRef.set(ref, numbered.seq)
        meeting.heardUntilMs[line.track] = Math.max(meeting.heardUntilMs[line.track], line.endMs)
        if (line.track === 'others' && line.kind === 'speech') this.putOffEnd(meeting, line.endMs)
        this.deps.onTranscript({ meetingId, type: 'line', ...numbered })
        this.uploader.schedule()
        break
      }
      case 'partial':
        this.deps.onTranscript({ meetingId, ...event })
        break
      case 'speaker': {
        const seq = meeting.seqByRef.get(event.ref)
        if (seq === undefined) return
        const number = this.speakerNumber(meeting, `${event.session}:${event.speaker}`)
        if (number === null) return
        this.label(meeting, seq, number)
        break
      }
      case 'speakers-merged':
        this.mergeSpeakers(
          meeting,
          `${event.session}:${event.from}`,
          `${event.session}:${event.to}`
        )
        break
      case 'speaker-names':
        this.nameSpeakers(meeting, event.session, event.names)
        break
      case 'speaker-stats':
        logger.info('A speech-to-text session told speakers apart', {
          meetingId,
          ...omit(event, ['type']),
        })
        break
      case 'keyterms-rejected':
        logger.warn('Speech-to-text kept its key terms', {
          track: event.track,
          reason: event.reason,
        })
        break
      case 'session-failed':
        // Once for each reason in a row: a track that cannot get one tries every few seconds.
        if (this.sessionFailures.get(event.track) === event.reason) return
        this.sessionFailures.set(event.track, event.reason)
        logger.warn('A speech-to-text session never became ready', {
          meetingId,
          track: event.track,
          reason: event.reason,
        })
        break
      case 'speech-summary':
        logger.info('A meeting track was transcribed', { meetingId, ...omit(event, ['type']) })
        break
      case 'track': {
        if (meeting.phase !== 'recording') return
        const { track, status } = event
        if (status === 'live') this.sessionFailures.delete(track)
        if (meeting.tracks[track] !== status) {
          logger.info('A meeting track changed status', { meetingId, track, status })
        }
        meeting.tracks[track] = status
        if (Object.values(meeting.tracks).every((each) => each === 'failed')) {
          void this.stop('capture_failed')
        }
        this.changed()
        break
      }
    }
  }

  /** The recorder page died. It is opened again, unless it keeps dying. */
  captureCrashed(): void {
    const { meeting } = this
    if (meeting?.phase !== 'recording') return
    const endMs = Math.round(meeting.clock.now())
    for (const track of MEETING_TRACKS) {
      const startMs = Math.max(meeting.heardUntilMs[track], endMs - HELD_SOUND_MS)
      if (startMs >= endMs) continue
      this.heard({ type: 'line', line: { track, kind: 'gap', text: '', startMs, endMs } })
    }
    const now = performance.now()
    const again = meeting.lastCrashAt !== null && now - meeting.lastCrashAt < MINUTE_MS
    meeting.lastCrashAt = now
    if (again) void this.stop('capture_failed')
    else this.hear(meeting)
  }

  /** A speech-to-text session for a track, if there is one to be had. */
  async openSpeechSession(track: DesktopMeetingTrack): Promise<SpeechSession | NoSpeechSession> {
    // Sim refuses a paused meeting, and may not have heard yet that this one no longer is.
    await this.beating
    const meeting = this.live()
    if (meeting?.phase !== 'recording') return { retryAfterMs: null }
    const { capture, id } = meeting
    try {
      const session = await this.deps.client.openSpeechSession(meeting, { track, capture })
      this.sessionRefusals.delete(track)
      return session
    } catch (error) {
      if (this.disposed) return { retryAfterMs: null }
      if (!(error instanceof MeetingRequestError)) {
        this.tellSessionRefused(id, track, { error: getErrorMessage(error) })
        return { retryAfterMs: null }
      }
      // Being offline is told by the heartbeat.
      if (error.failure === 'unreachable') this.connection = 'offline'
      else {
        const { failure, detail } = error
        this.tellSessionRefused(id, track, { failure, reason: detail.reason })
      }
      // Sim has it as paused, or gave it up while this Mac was offline; a heartbeat corrects that.
      if (error.detail.reason === 'not_recording') this.beat()
      else if (!error.transient) await this.handleRefusal(error, id, 'speech')
      return { retryAfterMs: error.detail.retryAfterMs ?? null }
    }
  }

  /** Logs why a track got no session, once for each reason in a row: it asks every few seconds. */
  private tellSessionRefused(
    meetingId: string,
    track: DesktopMeetingTrack,
    why: { error: string } | { failure: string; reason?: string }
  ): void {
    const key = JSON.stringify(why)
    if (this.sessionRefusals.get(track) === key) return
    this.sessionRefusals.set(track, key)
    logger.warn('Sim gave no speech-to-text session', { meetingId, track, ...why })
  }

  private get disposed(): boolean {
    return this.disposal.signal.aborted
  }

  private live(): Meeting | null {
    const { meeting } = this
    return meeting && isLivePhase(meeting.phase) ? meeting : null
  }

  private changed(): void {
    if (!this.disposed) this.deps.onState(this.state())
  }

  private async begin(
    open: () => Promise<DesktopMeetingActionResult>
  ): Promise<DesktopMeetingActionResult> {
    if (this.signedOut) return { ok: false, reason: 'signed_out' }
    if (this.opening || this.live()) return { ok: false, reason: 'already_recording' }
    this.opening = this.ending.then(open)
    try {
      return await this.opening
    } catch (error) {
      if (error instanceof MeetingRequestError) return refuse(error)
      throw error
    } finally {
      this.opening = null
    }
  }

  private async startMeeting(
    input: MeetingStart,
    options: StartOptions
  ): Promise<DesktopMeetingActionResult> {
    const { organizationId } = input
    const unanswered =
      this.unansweredStart?.organizationId === organizationId ? this.unansweredStart : null
    const attempt = unanswered ?? { organizationId, id: generateId(), at: Date.now() }
    let started: Awaited<ReturnType<MeetingClient['start']>>
    try {
      started = await this.requestStart(attempt, input, options.callNoticePostedIn)
    } catch (error) {
      const lost =
        error instanceof MeetingRequestError &&
        (error.failure === 'unreachable' || error.failure === 'unavailable')
      this.unansweredStart = lost ? attempt : null
      throw error
    }
    this.unansweredStart = null
    if (this.disposed) return { ok: false, reason: 'signed_out' }
    if (!started.active) {
      // The earlier start went through, and Sim has since given up on that meeting.
      return unanswered ? this.startMeeting(input, options) : { ok: false, reason: 'failed' }
    }
    const { title, startedAt, capture, ageMs } = started
    const { id, at } = attempt
    // Sim may have started it at any of the requests it has not been heard to answer, or only now.
    const elapsedMs = Math.max(0, Math.min(ageMs, Date.now() - at))
    const zeroAt = Date.now() - elapsedMs
    this.deps.outbox.add({ organizationId, id, title, startedAt, capture, zeroAt })
    const clock = new MeetingClock(elapsedMs)
    const keepsAudio = options.keepAudio ?? false
    this.record({ organizationId, id, title, startedAt, capture, clock, keepsAudio })
    return { ok: true }
  }

  private async requestStart(
    attempt: { organizationId: string; id: string },
    input: MeetingStart,
    callNoticePostedIn: CallSurface | undefined
  ): ReturnType<MeetingClient['start']> {
    let takeover = input.takeover ?? false
    for (let tries = 1; ; tries += 1) {
      try {
        return await this.deps.client.start(attempt, {
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          deviceId: this.deps.deviceId,
          takeover,
          calendarEvent: input.calendarEvent,
          callNoticePostedIn,
        })
      } catch (error) {
        if (!(error instanceof MeetingRequestError) || this.disposed) throw error
        // Nothing records here now, so what Sim has recording on this Mac was left behind.
        if (!takeover && error.detail.activeMeeting?.onThisDevice) takeover = true
        else if (error.failure !== 'unreachable' || tries >= START_ATTEMPTS) throw error
        else await sleep(START_RETRY_MS)
      }
    }
  }

  private async resumeMeeting(
    meeting: Meeting,
    { keepAudio: keepsAudio = false, callNoticePostedIn }: StartOptions
  ): Promise<DesktopMeetingActionResult> {
    const { deviceId, client, outbox } = this.deps
    const { resumable } = meeting
    if (!resumable) return { ok: false, reason: 'not_resumable' }
    try {
      const resumed = await client.resume(meeting, {
        capture: meeting.capture + 1,
        deviceId,
        callNoticePostedIn,
      })
      if (this.disposed) return { ok: false, reason: 'signed_out' }
      const { organizationId, id, startedAt, clock } = meeting
      const { title, capture } = resumed
      // Sim numbers lines of its own when it transcribes a capture again, past any this Mac gave.
      const nextSeq = Math.max(resumable.nextSeq, resumed.nextSeq ?? 0)
      const nextSpeaker = Math.max(resumable.nextSpeaker, resumed.nextSpeaker ?? 0)
      const zeroAt = Math.round(Date.now() - clock.now())
      outbox.add({ organizationId, id, title, startedAt, capture, zeroAt, nextSeq, nextSpeaker })
      this.record({ organizationId, id, title, startedAt, capture, clock, keepsAudio })
      return { ok: true }
    } catch (error) {
      if (error instanceof MeetingRequestError && error.detail.reason === 'not_resumable') {
        meeting.resumable = null
        this.changed()
      }
      throw error
    }
  }

  private record(
    meeting: Pick<
      Meeting,
      'organizationId' | 'id' | 'title' | 'startedAt' | 'capture' | 'clock' | 'keepsAudio'
    >
  ): void {
    const { keepsAudio, ...rest } = meeting
    this.meeting = { ...this.idle(rest), phase: 'recording', stoppedAtMs: null, keepsAudio }
    this.connection = 'online'
    this.stopTimers()
    this.heartbeatTimer = setInterval(() => this.beat(), HEARTBEAT_MS)
    this.tickTimer = setInterval(() => this.tick(), TICK_MS)
    this.hear(this.meeting)
  }

  private idle(
    meeting: Pick<Meeting, 'organizationId' | 'id' | 'title' | 'startedAt' | 'capture' | 'clock'>
  ): Meeting {
    return {
      ...meeting,
      phase: 'stopped',
      stoppedAtMs: meeting.clock.now(),
      tracks: { ...OPENING },
      notice: null,
      prompt: null,
      asking: null,
      keeps: false,
      resumable: null,
      lastCrashAt: null,
      heardUntilMs: { me: 0, others: 0 },
      seqByRef: new Map(),
      speakers: new Map(),
      speakerBySeq: new Map(),
      names: new Map(),
      nameByNumber: new Map(),
      keepsAudio: false,
    }
  }

  private hear(meeting: Meeting): void {
    const elapsedMs = meeting.clock.now()
    meeting.tracks = { ...OPENING }
    this.sessionRefusals.clear()
    this.sessionFailures.clear()
    meeting.heardUntilMs = { me: Math.round(elapsedMs), others: Math.round(elapsedMs) }
    this.deps.capture.start(elapsedMs, meeting.keepsAudio)
    this.changed()
  }

  private stopTimers(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.tickTimer) clearInterval(this.tickTimer)
    this.heartbeatTimer = null
    this.tickTimer = null
  }

  /** Tells Sim the meeting goes on, and whether it is paused, after any heartbeat under way. */
  private beat(): void {
    this.beating = this.beating
      .then(() => this.sendHeartbeat())
      .catch((error: unknown) => {
        logger.error('A heartbeat failed', { error: getErrorMessage(error) })
      })
  }

  private async sendHeartbeat(): Promise<void> {
    const meeting = this.live()
    if (!meeting || this.disposed) return
    const { id, capture } = meeting
    const status = meeting.phase === 'paused' ? 'paused' : 'recording'
    try {
      const { title, keyterms } = await this.deps.client.heartbeat(meeting, { capture, status })
      if (this.disposed || this.live() !== meeting) return
      const before = this.connection
      this.connection = 'online'
      meeting.title = title
      // Every time: a recorder page opened again learns them, and a session skips a repeat.
      if (keyterms) this.deps.capture.updateKeyterms(keyterms)
      this.changed()
      if (before !== 'online') void this.uploader.sendNow()
    } catch (error) {
      if (!(error instanceof MeetingRequestError) || this.disposed) return
      // Answers a recording that has since ended, or ended and resumed.
      if (this.live()?.capture !== capture || this.live()?.id !== id) return
      if (error.transient) this.connection = connectionAfter(error)
      else await this.handleRefusal(error, id, 'heartbeat')
      this.changed()
    }
  }

  private tick(): void {
    const meeting = this.live()
    if (!meeting) return
    if (performance.now() - this.turnsTakenAt >= SPEAKER_TURNS_MS) {
      this.turnsTakenAt = performance.now()
      this.keepSpeakerTurns(meeting.id, false)
    }
    if (meeting.clock.now() >= MAX_DURATION_MS) {
      void this.stop('time_limit')
      return
    }
    if (meeting.asking && performance.now() >= meeting.asking.stopsAt) {
      void this.stop('call_ended')
      return
    }
    this.updatePrompt(meeting)
  }

  /** Someone in the call still speaking puts the end off: the person may only be muted. */
  private putOffEnd({ asking }: Meeting, spokenUntilMs: number): void {
    if (!asking || spokenUntilMs < asking.askedAtMs) return
    asking.stopsAt = performance.now() + ANSWER_MS
  }

  private updatePrompt(meeting: Meeting): void {
    const prompt = meeting.asking
      ? 'still_recording'
      : meeting.clock.now() >= STOPPING_SOON_MS
        ? 'stopping_soon'
        : null
    if (prompt === meeting.prompt) return
    meeting.prompt = prompt
    this.changed()
  }

  /** The same for everything one person says within one speech-to-text session. */
  private speakerNumber(meeting: Meeting, speaker: string): number | null {
    const known = meeting.speakers.get(speaker)
    if (known !== undefined) return known
    const number = this.deps.outbox.numberSpeaker(meeting.id)
    if (number === null) return null
    meeting.speakers.set(speaker, number)
    const name = meeting.names.get(speaker)
    if (name !== undefined) this.nameNumber(meeting, number, name)
    return number
  }

  /**
   * Names the people a session told apart, as it made out from what was said. One with no number
   * yet takes the name once it has one: until it has spoken a line, there is nothing to name.
   */
  private nameSpeakers(meeting: Meeting, session: string, names: Record<string, string>): void {
    for (const [speaker, name] of Object.entries(names)) {
      const key = `${session}:${speaker}`
      meeting.names.set(key, name)
      const number = meeting.speakers.get(key)
      if (number !== undefined) this.nameNumber(meeting, number, name)
    }
  }

  private nameNumber(meeting: Meeting, number: number, said: string): void {
    // One Sim refuses would cost the labels sent alongside.
    const name = cleanName(said)
    if (!name || meeting.nameByNumber.get(number) === name) return
    meeting.nameByNumber.set(number, name)
    this.deps.outbox.addSpeakerName(meeting.id, { label: `Speaker ${number}`, name })
    this.uploader.schedule()
  }

  private label(meeting: Meeting, seq: number, speaker: number): void {
    const speakerLabel = `Speaker ${speaker}`
    meeting.speakerBySeq.set(seq, speaker)
    this.deps.outbox.addSpeaker(meeting.id, { seq, label: speakerLabel })
    this.uploader.schedule()
    this.deps.onTranscript({ meetingId: meeting.id, type: 'speaker', seq, speakerLabel })
  }

  /** Two people turned out to be one, who keeps the second's number in all that either said. */
  private mergeSpeakers(meeting: Meeting, from: string, to: string): void {
    const merged = meeting.speakers.get(from)
    if (merged === undefined) return
    const kept = meeting.speakers.get(to) ?? merged
    for (const [speaker, number] of meeting.speakers) {
      if (number === merged) meeting.speakers.set(speaker, kept)
    }
    meeting.speakers.set(to, kept)
    // The lines go to the kept number, so a name only the merged one had goes with them.
    const name =
      meeting.names.get(to) ??
      (meeting.nameByNumber.has(kept) ? undefined : meeting.nameByNumber.get(merged))
    if (name !== undefined) this.nameNumber(meeting, kept, name)
    if (kept === merged) return
    for (const [seq, number] of meeting.speakerBySeq) {
      if (number === merged) this.label(meeting, seq, kept)
    }
  }

  /**
   * Acts on Sim refusing something for a meeting, whether it is being recorded or only still
   * being sent. False when there is nothing to do but try again.
   */
  private async handleRefusal(
    error: MeetingRequestError,
    meetingId: string,
    request: 'lines' | 'labels' | 'stop' | 'heartbeat' | 'speech',
    seqs: readonly number[] = []
  ): Promise<boolean> {
    const { outbox } = this.deps
    // What Sim will no longer take for the meeting includes its audio.
    const refusesAudio =
      error.failure === 'gone' ||
      error.failure === 'forbidden' ||
      (error.failure === 'conflict' && request === 'stop')
    if (refusesAudio) void this.deps.audio.vault.discard(meetingId)
    switch (error.failure) {
      case 'signed_out':
        if (!(await this.deps.isSignedOut())) return false
        if (this.disposed) return true
        // What is unsent stays for the person's return, and nobody else may send it.
        this.signedOut = true
        this.uploader.dispose()
        this.cutOff('signed_out')
        return true
      case 'gone':
        outbox.remove(meetingId)
        if (this.meeting?.id === meetingId) this.cutOff('deleted')
        return true
      case 'forbidden': {
        // Sim still takes the Stop, so what it has is summarized.
        const unsent = outbox.get(meetingId)
        if (unsent && request !== 'stop') {
          outbox.discardLines(
            meetingId,
            [...unsent.lines, ...unsent.speakers].map(({ seq }) => seq)
          )
          outbox.dropSpeakerNames(meetingId, unsent.speakerNames)
          outbox.dropSpeakerTurns(meetingId, unsent.speakerTurns)
          outbox.setStage(meetingId, 'stopping')
        } else {
          outbox.remove(meetingId)
        }
        if (this.meeting?.id === meetingId) this.cutOff('access_removed')
        return true
      }
      case 'out_of_usage':
        if (this.live()?.id !== meetingId) return false
        await this.finish('stopping', 'out_of_usage')
        return true
      case 'conflict': {
        outbox.discardLines(meetingId, seqs)
        if (request === 'stop') {
          const entry = outbox.get(meetingId)
          outbox.remove(meetingId)
          if (entry) this.settled(entry, false)
          return true
        }
        const elsewhere = error.detail.reason === 'stopped_elsewhere'
        const over = elsewhere || error.detail.reason === 'superseded'
        if (this.live()?.id === meetingId) {
          await this.finish(over ? 'ended' : 'stopping', elsewhere ? 'stopped_elsewhere' : 'ended')
        } else if (over) {
          outbox.setStage(meetingId, 'ended')
        }
        return true
      }
      default:
        return false
    }
  }

  /** Keeps who the meeting app showed speaking, to send with the labels. */
  private keepSpeakerTurns(meetingId: string, final: boolean): void {
    const turns = this.deps.takeSpeakerTurns(meetingId, final)
    if (turns.length === 0) return
    this.deps.outbox.addSpeakerTurns(meetingId, turns)
    this.uploader.schedule()
  }

  /** Says again what was said of lines under the numbers they used to have. */
  private tellRenumbered(meetingId: string, renumbered: ReadonlyMap<number, number>): void {
    const { lines = [], speakers = [] } = this.deps.outbox.get(meetingId) ?? {}
    for (const [replacesSeq, seq] of renumbered) {
      const line = lines.find((candidate) => candidate.seq === seq)
      if (!line) continue
      const { heardAt: _heardAt, ...told } = line
      this.deps.onTranscript({ meetingId, type: 'line', ...told, replacesSeq })
      const speaker = speakers.find((candidate) => candidate.seq === seq)
      if (!speaker) continue
      this.deps.onTranscript({ meetingId, type: 'speaker', seq, speakerLabel: speaker.label })
    }
  }

  /** Ends the recording after hearing it out; `stage` is what Sim is then still owed. */
  private async finish(
    stage: 'stopping' | 'ended',
    notice: DesktopMeetingNotice | null
  ): Promise<void> {
    const meeting = this.live()
    if (!meeting) return this.ending
    this.close(meeting, 'saving', notice)
    this.ending = this.hearOut(meeting, stage)
    await this.ending
  }

  private async hearOut(meeting: Meeting, stage: 'stopping' | 'ended'): Promise<void> {
    // Before anything waits, so that they go before the Stop.
    this.keepSpeakerTurns(meeting.id, true)
    await this.deps.capture.halt()
    // Whatever reached it, ended or not: a page gone during a long pause says nothing more.
    const target = { meetingId: meeting.id, capture: meeting.capture }
    if (stage === 'stopping') await this.deps.audio.vault.seal(target)
    else await this.deps.audio.vault.discard(meeting.id, meeting.capture)
    if (this.disposed) return
    if (!this.deps.outbox.get(meeting.id)) {
      // Cut off while it was being heard out.
      meeting.phase = 'stopped'
      this.changed()
      return
    }
    this.deps.outbox.setStage(meeting.id, stage)
    void this.uploader.sendNow()
  }

  /** Ends the recording at once, keeping nothing more of it. */
  private cutOff(notice: DesktopMeetingNotice): void {
    const { meeting } = this
    if (!meeting || meeting.phase === 'stopped') return
    this.deps.capture.abort()
    void this.deps.audio.vault.discard(meeting.id)
    // Named, as it may have no audio yet, and what is still on its way must not be kept.
    void this.deps.audio.vault.discard(meeting.id, meeting.capture)
    this.close(meeting, 'stopped', notice)
    void this.uploader.sendNow()
  }

  private close(
    meeting: Meeting,
    phase: 'saving' | 'stopped',
    notice: DesktopMeetingNotice | null
  ): void {
    this.stopTimers()
    meeting.phase = phase
    meeting.stoppedAtMs = meeting.clock.now()
    meeting.notice = notice
    meeting.prompt = null
    meeting.asking = null
    this.changed()
  }

  /** Sim has everything there was to send for a meeting. */
  private settled(entry: OutboxMeeting, resumes: boolean): void {
    this.deps.onSettled({ organizationId: entry.organizationId, id: entry.id })
    const { meeting } = this
    if (meeting?.id === entry.id) {
      meeting.phase = 'stopped'
      meeting.resumable =
        resumes && meeting.notice !== 'access_removed' ? this.resumable(entry) : null
      this.changed()
    } else if (resumes && !meeting && !this.opening) {
      // Cut off by a crash or a quit, and only now over.
      const resumable = this.resumable(entry)
      if (!resumable) return
      const clock = new MeetingClock(Math.max(0, Date.now() - entry.zeroAt))
      const { organizationId, id, title, startedAt, capture } = entry
      this.meeting = {
        ...this.idle({ organizationId, id, title, startedAt, capture, clock }),
        resumable,
      }
      this.changed()
    }
  }

  private resumable({ zeroAt, nextSeq, nextSpeaker }: OutboxMeeting): Meeting['resumable'] {
    const until = Math.min(Date.now() + RESUME_WINDOW_MS, zeroAt + MAX_DURATION_MS)
    return until > Date.now() ? { until, nextSeq, nextSpeaker } : null
  }
}
