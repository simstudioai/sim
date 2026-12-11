import type {
  DesktopMeetingActionResult,
  DesktopMeetingNotice,
  DesktopMeetingRecording,
  DesktopMeetingRefusal,
  DesktopMeetingStart,
  DesktopMeetingTrack,
  DesktopMeetingTranscriptEvent,
} from '@sim/desktop-bridge'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import {
  type MeetingClient,
  MeetingRequestError,
  type MeetingRequestFailure,
} from '@/main/meetings/client'
import { type MeetingOutbox, type OutboxMeeting, RESUME_WINDOW_MS } from '@/main/meetings/outbox'
import { MeetingUploader } from '@/main/meetings/uploader'
import type { CaptureEvent, SpeechSession } from '@/shared/meeting-capture'
import { MeetingClock } from '@/shared/meeting-clock'

const MINUTE_MS = 60_000
/** A meeting spans at most this long from its first start, pauses and resumes included. */
const MAX_DURATION_MS = 180 * MINUTE_MS
const STOPPING_SOON_MS = MAX_DURATION_MS - 10 * MINUTE_MS
/** After its calendar event ends: when the recording asks, and when it stops unanswered. */
const STILL_RECORDING_AFTER_MS = 8 * MINUTE_MS
const STOP_AFTER_EVENT_MS = 10 * MINUTE_MS
const TRANSCRIPTION_OUTAGE_MS = 2 * MINUTE_MS

const HEARTBEAT_MS = 30_000
const TICK_MS = 5_000
const START_ATTEMPTS = 3
const FLUSH_MS = 1_000
const START_RETRY_MS = 1_000

const FAILED_TO_START: Record<MeetingRequestFailure, DesktopMeetingRefusal> = {
  unreachable: 'offline',
  failed: 'failed',
  rate_limited: 'rate_limited',
  signed_out: 'signed_out',
  out_of_usage: 'out_of_usage',
  forbidden: 'access_removed',
  gone: 'failed',
  conflict: 'failed',
}

/** Hears the meeting. The way it captures sound is its own business. */
export interface MeetingCapture {
  start(elapsedMs: number): void
  sync(elapsedMs: number): void
  /** Has what is being said right now reported. */
  flush(): Promise<void>
  /** Stops hearing, once what was still being said has been reported. */
  halt(): Promise<void>
  /** Stops hearing at once. */
  abort(): void
  retry(track: DesktopMeetingTrack): void
}

interface RecorderDeps {
  client: MeetingClient
  outbox: MeetingOutbox
  capture: MeetingCapture
  deviceId: string
  /** Whether the person really is signed out, when Sim says so. */
  isSignedOut(): Promise<boolean>
  onState(recording: DesktopMeetingRecording | null): void
  onTranscript(event: DesktopMeetingTranscriptEvent): void
}

interface Meeting {
  organizationId: string
  id: string
  title: string
  startedAt: string
  capture: number
  phase: DesktopMeetingRecording['phase']
  clock: MeetingClock
  tracks: DesktopMeetingRecording['tracks']
  notice: DesktopMeetingNotice | null
  prompt: DesktopMeetingRecording['prompt']
  /** When its calendar event ends, until the person says to keep recording. */
  eventEndsAt: number | null
  resumableUntil: number | null
  /** Since when neither track can be transcribed, though Sim can be reached. */
  outageSince: number | null
  lastCrashAt: number | null
  seqByRef: Map<string, number>
}

const OPENING: DesktopMeetingRecording['tracks'] = { me: 'starting', others: 'starting' }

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
  private starting = false
  private reachable = true
  private disposed = false
  private beating: Promise<void> = Promise.resolve()
  /** The last recording being heard out, which must be over before another is heard. */
  private ending: Promise<void> = Promise.resolve()
  private heartbeatTimer: NodeJS.Timeout | null = null
  private tickTimer: NodeJS.Timeout | null = null
  /** A start Sim may have accepted without this Mac hearing so; sent again under the same id. */
  private unansweredStart: { organizationId: string; id: string; at: number } | null = null
  private readonly uploader: MeetingUploader

  constructor(private readonly deps: RecorderDeps) {
    this.uploader = new MeetingUploader({
      client: deps.client,
      outbox: deps.outbox,
      onRefused: (error, { meetingId, request, seqs }) =>
        this.handleRefusal(error, meetingId, request, seqs),
      onRenumbered: (meetingId, renumbered) => {
        if (this.meeting?.id !== meetingId) return
        for (const [ref, seq] of this.meeting.seqByRef) {
          this.meeting.seqByRef.set(ref, renumbered.get(seq) ?? seq)
        }
      },
      onPass: (error) => {
        this.reachable = error === null
        this.changed()
      },
      onSettled: (meetingId) => this.settled(meetingId),
    })
  }

  /** Sends what an earlier run left behind, and offers to resume what it just recorded. */
  restore(): void {
    const stopped = this.deps.outbox
      .meetings()
      .filter(({ stage }) => stage === 'stopped')
      .at(-1)
    if (stopped) this.offerResume(stopped)
    void this.uploader.sendNow()
  }

  state(): DesktopMeetingRecording | null {
    const { meeting } = this
    if (!meeting) return null
    const { phase, resumableUntil } = meeting
    return {
      organizationId: meeting.organizationId,
      meetingId: meeting.id,
      title: meeting.title,
      phase,
      startedAt: meeting.startedAt,
      elapsedMs: Math.round(meeting.clock.now()),
      capture: meeting.capture,
      tracks: { ...meeting.tracks },
      connection: this.reachable ? 'online' : 'reconnecting',
      unsentLines: this.deps.outbox.get(meeting.id)?.lines.length ?? 0,
      notice: meeting.notice,
      prompt: meeting.prompt,
      resumableUntil:
        phase === 'stopped' && resumableUntil ? new Date(resumableUntil).toISOString() : null,
    }
  }

  isRecording(): boolean {
    return this.live() !== null
  }

  async start(input: DesktopMeetingStart): Promise<DesktopMeetingActionResult> {
    return this.begin(() => this.startMeeting(input))
  }

  pause(notice: DesktopMeetingNotice | null = null): void {
    const meeting = this.live()
    if (meeting?.phase !== 'recording') return
    meeting.phase = 'paused'
    meeting.notice = notice
    meeting.outageSince = null
    void this.deps.capture.halt()
    this.beat()
    this.changed()
  }

  /** Goes on after a pause, or after a Stop if that is still allowed. */
  async resume(): Promise<DesktopMeetingActionResult> {
    const { meeting } = this
    if (meeting?.phase === 'paused') {
      meeting.phase = 'recording'
      meeting.notice = null
      this.beat()
      this.hear(meeting)
      return { ok: true }
    }
    if (meeting?.phase === 'recording') return { ok: false, reason: 'already_recording' }
    if (meeting?.phase !== 'stopped' || !meeting.resumableUntil) {
      return { ok: false, reason: 'not_resumable' }
    }
    return this.begin(() => this.resumeMeeting(meeting))
  }

  /** Ends the recording; its lines, and then the Stop itself, follow as Sim can be reached. */
  async stop(notice: DesktopMeetingNotice | null = null): Promise<void> {
    await this.finish('stopping', notice)
  }

  keepRecording(): void {
    const { meeting } = this
    if (meeting?.prompt !== 'still_recording') return
    meeting.eventEndsAt = null
    meeting.prompt = null
    this.changed()
  }

  retryTrack(track: DesktopMeetingTrack): void {
    const { meeting } = this
    if (meeting?.phase !== 'recording' || meeting.tracks[track] !== 'failed') return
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

  /** The Mac is about to sleep. */
  suspend(): void {
    this.meeting?.clock.suspend()
  }

  /** The Mac is awake again. */
  wake(): void {
    const { meeting } = this
    if (!meeting) return
    meeting.clock.resume()
    this.deps.capture.sync(meeting.clock.now())
    this.tick()
    if (this.live()) this.beat()
    void this.uploader.sendNow()
  }

  /** Lets go of the account at once. What the outbox holds is for the caller to keep or delete. */
  dispose(): void {
    this.disposed = true
    this.stopTimers()
    this.uploader.dispose()
    this.deps.capture.abort()
    this.meeting = null
    this.deps.onState(null)
  }

  /** What the recorder page hears. */
  heard(event: CaptureEvent): void {
    const { meeting } = this
    if (!meeting || this.disposed) return
    const meetingId = meeting.id
    switch (event.type) {
      case 'line': {
        const { ref, ...line } = event.line
        const numbered = this.deps.outbox.addLine(meetingId, line)
        if (!numbered) return
        if (ref) meeting.seqByRef.set(ref, numbered.seq)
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
        const { speakerLabel } = event
        this.deps.outbox.addSpeaker(meetingId, { seq, label: speakerLabel })
        this.uploader.schedule()
        this.deps.onTranscript({ meetingId, type: 'speaker', seq, speakerLabel })
        break
      }
      case 'track':
        if (meeting.phase !== 'recording') return
        meeting.tracks[event.track] = event.status
        if (Object.values(meeting.tracks).every((status) => status === 'failed')) {
          void this.stop('capture_failed')
        }
        this.changed()
        break
    }
  }

  /** The recorder page died. It is opened again, unless it keeps dying. */
  captureCrashed(): void {
    const { meeting } = this
    if (meeting?.phase !== 'recording') return
    const now = performance.now()
    const again = meeting.lastCrashAt !== null && now - meeting.lastCrashAt < MINUTE_MS
    meeting.lastCrashAt = now
    if (again) void this.stop('capture_failed')
    else this.hear(meeting)
  }

  /** A speech-to-text session for a track, or null when it should ask again later. */
  async openSpeechSession(track: DesktopMeetingTrack): Promise<SpeechSession | null> {
    // Sim refuses a paused meeting, and may not have heard yet that this one no longer is.
    await this.beating
    const meeting = this.live()
    if (meeting?.phase !== 'recording') return null
    const { capture, id } = meeting
    try {
      return await this.deps.client.openSpeechSession(meeting, { track, capture })
    } catch (error) {
      if (!(error instanceof MeetingRequestError) || this.disposed) return null
      if (error.failure === 'unreachable') this.reachable = false
      // Sim has it as paused, or gave it up while this Mac was offline; a heartbeat corrects that.
      if (error.detail.reason === 'not_recording') this.beat()
      else if (!error.transient) await this.handleRefusal(error, id, 'speech')
      return null
    }
  }

  private live(): Meeting | null {
    const { meeting } = this
    return meeting && (meeting.phase === 'recording' || meeting.phase === 'paused') ? meeting : null
  }

  private changed(): void {
    if (!this.disposed) this.deps.onState(this.state())
  }

  private async begin(
    open: () => Promise<DesktopMeetingActionResult>
  ): Promise<DesktopMeetingActionResult> {
    if (this.starting || this.live()) return { ok: false, reason: 'already_recording' }
    this.starting = true
    try {
      await this.ending
      return await open()
    } catch (error) {
      if (error instanceof MeetingRequestError) return refuse(error)
      throw error
    } finally {
      this.starting = false
    }
  }

  private async startMeeting(input: DesktopMeetingStart): Promise<DesktopMeetingActionResult> {
    const { organizationId } = input
    const unanswered =
      this.unansweredStart?.organizationId === organizationId ? this.unansweredStart : null
    const attempt = unanswered ?? { organizationId, id: generateId(), at: Date.now() }
    let started: Awaited<ReturnType<MeetingClient['start']>>
    try {
      started = await this.requestStart(attempt, input)
    } catch (error) {
      const lost = error instanceof MeetingRequestError && error.failure === 'unreachable'
      this.unansweredStart = lost ? attempt : null
      throw error
    }
    this.unansweredStart = null
    if (this.disposed) return { ok: false, reason: 'signed_out' }
    if (!started.active) {
      // The earlier start went through, and Sim has since given up on that meeting.
      return unanswered ? this.startMeeting(input) : { ok: false, reason: 'failed' }
    }
    const { title, startedAt, capture } = started
    const { id, at } = attempt
    const zeroAt = unanswered ? at : Date.now()
    const eventEndsAt = input.scheduledEndAt ? Date.parse(input.scheduledEndAt) : Number.NaN
    this.deps.outbox.add({ organizationId, id, title, startedAt, capture, zeroAt })
    this.record({
      organizationId,
      id,
      title,
      startedAt,
      capture,
      clock: new MeetingClock(Math.max(0, Date.now() - zeroAt)),
      eventEndsAt: Number.isNaN(eventEndsAt) ? null : eventEndsAt,
    })
    return { ok: true }
  }

  private async requestStart(
    attempt: { organizationId: string; id: string },
    input: DesktopMeetingStart
  ): ReturnType<MeetingClient['start']> {
    let takeover = input.takeover ?? false
    for (let tries = 1; ; tries += 1) {
      try {
        return await this.deps.client.start(attempt, {
          ...(input.title ? { title: input.title } : {}),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          deviceId: this.deps.deviceId,
          takeover,
        })
      } catch (error) {
        if (!(error instanceof MeetingRequestError) || this.disposed) throw error
        const inTheWay = error.detail.activeMeeting?.id
        // This Mac has already stopped that one, and only has yet to say so.
        if (!takeover && inTheWay && this.deps.outbox.get(inTheWay)) takeover = true
        else if (error.failure !== 'unreachable' || tries >= START_ATTEMPTS) throw error
        else await sleep(START_RETRY_MS)
      }
    }
  }

  private async resumeMeeting(meeting: Meeting): Promise<DesktopMeetingActionResult> {
    const { deviceId, client, outbox } = this.deps
    try {
      const resumed = await client.resume(meeting, { capture: meeting.capture + 1, deviceId })
      if (this.disposed) return { ok: false, reason: 'signed_out' }
      if (!outbox.get(meeting.id)) return { ok: false, reason: 'not_resumable' }
      outbox.resume(meeting.id, resumed.capture)
      const { organizationId, id, startedAt, clock } = meeting
      const { title, capture } = resumed
      this.record({ organizationId, id, title, startedAt, capture, clock, eventEndsAt: null })
      return { ok: true }
    } catch (error) {
      if (error instanceof MeetingRequestError && error.detail.reason === 'not_resumable') {
        meeting.resumableUntil = null
        this.changed()
      }
      throw error
    }
  }

  private record(
    meeting: Pick<
      Meeting,
      'organizationId' | 'id' | 'title' | 'startedAt' | 'capture' | 'clock' | 'eventEndsAt'
    >
  ): void {
    this.meeting = { ...this.idle(meeting), phase: 'recording', eventEndsAt: meeting.eventEndsAt }
    this.reachable = true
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
      tracks: { ...OPENING },
      notice: null,
      prompt: null,
      eventEndsAt: null,
      resumableUntil: null,
      outageSince: null,
      lastCrashAt: null,
      seqByRef: new Map(),
    }
  }

  private hear(meeting: Meeting): void {
    meeting.tracks = { ...OPENING }
    this.deps.capture.start(meeting.clock.now())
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
    this.beating = this.beating.then(() => this.sendHeartbeat())
  }

  private async sendHeartbeat(): Promise<void> {
    const meeting = this.live()
    if (!meeting || this.disposed) return
    const { id, capture } = meeting
    const status = meeting.phase === 'paused' ? 'paused' : 'recording'
    try {
      const { title } = await this.deps.client.heartbeat(meeting, { capture, status })
      if (this.disposed || this.live() !== meeting) return
      const wasReachable = this.reachable
      this.reachable = true
      meeting.title = title
      this.changed()
      if (!wasReachable) void this.uploader.sendNow()
    } catch (error) {
      if (!(error instanceof MeetingRequestError) || this.disposed) return
      // Answers a recording that has since ended, or ended and resumed.
      if (this.live()?.capture !== capture || this.live()?.id !== id) return
      if (error.failure === 'unreachable') this.reachable = false
      if (!error.transient) await this.handleRefusal(error, id, 'heartbeat')
      this.changed()
    }
  }

  private tick(): void {
    const meeting = this.live()
    if (!meeting) return
    const elapsedMs = meeting.clock.now()
    if (elapsedMs >= MAX_DURATION_MS) {
      void this.stop('time_limit')
      return
    }
    const sinceEvent = meeting.eventEndsAt === null ? null : Date.now() - meeting.eventEndsAt
    if (sinceEvent !== null && sinceEvent >= STOP_AFTER_EVENT_MS) {
      // Unanswered, rather than never asked: the Mac may have slept through the question.
      if (meeting.prompt === 'still_recording') {
        void this.stop('calendar_event_ended')
        return
      }
      meeting.eventEndsAt = Date.now() - STILL_RECORDING_AFTER_MS
    }
    const prompt =
      sinceEvent !== null && sinceEvent >= STILL_RECORDING_AFTER_MS
        ? 'still_recording'
        : elapsedMs >= STOPPING_SOON_MS
          ? 'stopping_soon'
          : null
    if (prompt !== meeting.prompt) {
      meeting.prompt = prompt
      this.changed()
    }
    this.watchTranscription(meeting)
  }

  /** Pauses when speech-to-text has been down for long, rather than lose more of the meeting. */
  private watchTranscription(meeting: Meeting): void {
    const statuses = Object.values(meeting.tracks).filter((status) => status !== 'failed')
    const down =
      meeting.phase === 'recording' &&
      this.reachable &&
      statuses.every((status) => status === 'reconnecting')
    if (!down) {
      meeting.outageSince = null
      return
    }
    meeting.outageSince ??= performance.now()
    if (performance.now() - meeting.outageSince >= TRANSCRIPTION_OUTAGE_MS) {
      this.pause('transcription_unavailable')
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
    switch (error.failure) {
      case 'signed_out':
        if (!(await this.deps.isSignedOut())) return false
        if (this.disposed) return true
        for (const { id } of [...outbox.meetings()]) outbox.remove(id)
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
          outbox.remove(meetingId)
          this.settled(meetingId)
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

  /** Ends the recording after hearing it out; `stage` is what Sim is then still owed. */
  private async finish(
    stage: 'stopping' | 'ended',
    notice: DesktopMeetingNotice | null
  ): Promise<void> {
    const meeting = this.live()
    if (!meeting) return
    this.close(meeting, 'saving', notice)
    this.ending = this.deps.capture.halt()
    await this.ending
    if (this.disposed) return
    if (!this.deps.outbox.get(meeting.id)) {
      this.settled(meeting.id)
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
    meeting.notice = notice
    meeting.prompt = null
    this.changed()
  }

  /** Sim has everything there was to send for a meeting. */
  private settled(meetingId: string): void {
    const entry = this.deps.outbox.get(meetingId)
    if (this.meeting?.id === meetingId) {
      this.meeting.phase = 'stopped'
      this.meeting.resumableUntil =
        entry?.stage === 'stopped' && this.meeting.notice !== 'access_removed'
          ? this.resumableUntil(entry)
          : null
      this.changed()
    } else if (entry && !this.meeting && !this.starting) {
      this.offerResume(entry)
    }
  }

  private resumableUntil({ stoppedAt, zeroAt }: OutboxMeeting): number | null {
    if (stoppedAt === null) return null
    const until = Math.min(stoppedAt + RESUME_WINDOW_MS, zeroAt + MAX_DURATION_MS)
    return until > Date.now() ? until : null
  }

  private offerResume(entry: OutboxMeeting): void {
    const resumableUntil = this.resumableUntil(entry)
    if (resumableUntil === null) return
    const clock = new MeetingClock(Math.max(0, Date.now() - entry.zeroAt))
    this.meeting = { ...this.idle({ ...entry, clock }), resumableUntil }
    this.changed()
  }
}
