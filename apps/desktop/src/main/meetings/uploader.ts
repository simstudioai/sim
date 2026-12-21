import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type AudioUpload, type MeetingClient, MeetingRequestError } from '@/main/meetings/client'
import type { MeetingOutbox, OutboxMeeting } from '@/main/meetings/outbox'

const logger = createLogger('MeetingUploader')

/** The most lines Sim takes at once. */
const BATCH_SIZE = 200
/** The most turns of who the meeting app showed speaking that Sim takes at once. */
const TURNS_BATCH_SIZE = 1_000
/** Gathers the lines of a few seconds into one request. */
const BATCH_DELAY_MS = 2_000
const RETRY_MS = 5_000
const QUICK_RETRIES = 12
const SLOW_RETRY_MS = 30_000

/** The request Sim refused, and the lines it was about. */
interface RefusedUpload {
  meetingId: string
  request: 'lines' | 'labels' | 'stop'
  seqs: number[]
}

interface MeetingUploaderDeps {
  client: Pick<MeetingClient, 'append' | 'label' | 'stop'>
  outbox: MeetingOutbox
  /** Deals with a refusal; false when the request should simply be sent again later. */
  onRefused(error: MeetingRequestError, upload: RefusedUpload): Promise<boolean>
  /** Lines were given new numbers, from old to new. */
  onRenumbered(meetingId: string, renumbered: ReadonlyMap<number, number>): void
  /** Whether the last pass got everything through. */
  onPass(error: MeetingRequestError | null): void
  /** Nothing more is owed for a meeting, which Sim may say can be resumed. */
  onSettled(meeting: OutboxMeeting, resumable: boolean): void
  /**
   * The audio this run holds of a meeting's last capture, said with its Stop. A Stop sent by a
   * later run has none: the keys to it went with the run that recorded it.
   */
  audioOf(meeting: OutboxMeeting): { track: DesktopMeetingTrack; bytes: number }[]
  /** What Sim asked of the audio of a capture whose Stop it took; nothing means delete it. */
  onAudio(meeting: OutboxMeeting, capture: number, uploads: AudioUpload[]): void
}

/**
 * Sends Sim everything the outbox holds, one request at a time, until none is left. A meeting's
 * Stop goes last, once Sim has every line.
 */
export class MeetingUploader {
  private timer: NodeJS.Timeout | null = null
  private running: Promise<void> | null = null
  private again = false
  private failedPasses = 0
  private disposed = false
  /** When Sim, having asked to be left alone, may be sent anything again. */
  private notBefore = 0

  constructor(private readonly deps: MeetingUploaderDeps) {}

  /** Sends soon, gathering lines; while Sim is out of reach, at the next retry. */
  schedule(): void {
    if (this.failedPasses === 0) this.setTimer(BATCH_DELAY_MS)
  }

  /** Sends now, and finishes once everything has been sent or could not be. */
  sendNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.disposed) return Promise.resolve()
    const waitMs = this.notBefore - performance.now()
    if (waitMs > 0) {
      this.setTimer(waitMs)
      return this.running ?? Promise.resolve()
    }
    if (this.running) this.again = true
    this.running ??= this.run().catch((error: unknown) =>
      logger.error('Could not say how sending went', { error: getErrorMessage(error) })
    )
    return this.running
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
  }

  private setTimer(delayMs: number): void {
    if (this.disposed || this.timer) return
    this.timer = setTimeout(() => void this.sendNow(), delayMs)
  }

  private async run(): Promise<void> {
    let failure: MeetingRequestError | null
    try {
      do {
        this.again = false
        failure = await this.sendAll()
      } while (this.again && !this.disposed)
    } catch (error) {
      logger.error('Could not send what meetings owe', { error: getErrorMessage(error) })
      failure = new MeetingRequestError('failed', getErrorMessage(error))
    }
    this.running = null
    if (this.disposed) return

    this.failedPasses = failure ? this.failedPasses + 1 : 0
    if (failure) {
      this.notBefore = performance.now() + (failure.detail.retryAfterMs ?? 0)
      const delayMs = this.failedPasses <= QUICK_RETRIES ? RETRY_MS : SLOW_RETRY_MS
      this.setTimer(Math.max(delayMs, failure.detail.retryAfterMs ?? 0))
    }
    this.deps.onPass(failure)
  }

  private async sendAll(): Promise<MeetingRequestError | null> {
    this.deps.outbox.dropExpired()
    let failure: MeetingRequestError | null = null
    for (const { id } of [...this.deps.outbox.meetings()]) {
      failure = (await this.sendMeeting(id)) ?? failure
      if (this.disposed || failure?.failure === 'unreachable') break
    }
    return failure
  }

  /** Sends all that a meeting owes, or returns what is in the way. */
  private async sendMeeting(id: string): Promise<MeetingRequestError | null> {
    const { outbox, client } = this.deps
    for (;;) {
      const meeting = outbox.get(id)
      if (this.disposed || !meeting) return null
      // A copy: lines may be taken away while they are being sent.
      const lines = meeting.lines.slice(0, BATCH_SIZE).map(({ heardAt: _heardAt, ...line }) => line)
      // Only of lines Sim has, which are all those no longer here.
      const speakers = lines.length > 0 ? [] : meeting.speakers.slice(0, BATCH_SIZE)
      const speakerNames = lines.length > 0 ? [] : meeting.speakerNames
      const speakerTurns = lines.length > 0 ? [] : meeting.speakerTurns.slice(0, TURNS_BATCH_SIZE)
      const labels = speakers.length + speakerNames.length + speakerTurns.length > 0
      const request = lines.length > 0 ? 'lines' : labels ? 'labels' : 'stop'
      if (request === 'stop' && meeting.stage === 'ended') {
        outbox.remove(id)
        this.deps.onAudio(meeting, meeting.capture, [])
        this.deps.onSettled(meeting, false)
        return null
      }
      if (request === 'stop' && meeting.stage !== 'stopping') return null
      try {
        if (request === 'lines') {
          // A number must be on disk before Sim sees it, or a crash would use it twice.
          await outbox.saved()
          const { accepted, reused } = await client.append(meeting, lines)
          // Sim has these whatever happens next, and must not be sent them again.
          outbox.dropLines(id, accepted)
          if (this.disposed) return null
          if (accepted.length === 0 && reused.length === 0) {
            return new MeetingRequestError('failed', 'Sim took none of the lines')
          }
          const renumbered = outbox.renumber(id, reused)
          if (renumbered.size > 0) this.deps.onRenumbered(id, renumbered)
        } else if (request === 'labels') {
          await client.label(meeting, { speakers, speakerNames, speakerTurns })
          outbox.dropSpeakers(id, speakers)
          outbox.dropSpeakerNames(id, speakerNames)
          outbox.dropSpeakerTurns(id, speakerTurns)
          if (this.disposed) return null
        } else {
          const { resumable, uploads } = await client.stop(
            meeting,
            meeting.capture,
            this.deps.audioOf(meeting)
          )
          if (this.disposed) return null
          this.deps.onAudio(meeting, meeting.capture, uploads)
          outbox.remove(id)
          this.deps.onSettled(meeting, resumable)
          return null
        }
      } catch (error) {
        if (this.disposed) return null
        if (!(error instanceof MeetingRequestError)) {
          logger.error('Could not send meeting lines', { error: getErrorMessage(error) })
          return new MeetingRequestError('failed', getErrorMessage(error))
        }
        // A label is never worth holding up a line or the Stop for.
        if (request === 'labels' && (error.failure === 'failed' || error.failure === 'conflict')) {
          outbox.dropSpeakers(id, speakers)
          outbox.dropSpeakerNames(id, speakerNames)
          outbox.dropSpeakerTurns(id, speakerTurns)
          continue
        }
        const seqs = lines.map((line) => line.seq)
        const handled =
          !error.transient && (await this.deps.onRefused(error, { meetingId: id, request, seqs }))
        if (!handled) return error
      }
    }
  }
}
