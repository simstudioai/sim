import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type MeetingClient, MeetingRequestError } from '@/main/meetings/client'
import type { MeetingOutbox } from '@/main/meetings/outbox'

const logger = createLogger('MeetingUploader')

/** The most lines Sim takes at once. */
const BATCH_SIZE = 200
/** Gathers the lines of a few seconds into one request. */
const BATCH_DELAY_MS = 2_000
const RETRY_MS = 5_000
const QUICK_RETRIES = 12
const SLOW_RETRY_MS = 30_000

/** The request Sim refused, and the lines it was about. */
export interface RefusedUpload {
  meetingId: string
  request: 'lines' | 'stop'
  seqs: number[]
}

interface MeetingUploaderDeps {
  client: Pick<MeetingClient, 'append' | 'stop'>
  outbox: MeetingOutbox
  /** Deals with a refusal; false when the request should simply be sent again later. */
  onRefused(error: MeetingRequestError, upload: RefusedUpload): Promise<boolean>
  /** Whether the last pass got everything through. */
  onPass(error: MeetingRequestError | null): void
  /** Nothing more is owed for a meeting. */
  onSettled(meetingId: string): void
}

/**
 * Sends Sim everything the outbox holds, one request at a time, until none is left. A meeting's
 * Stop goes last, once Sim has every line.
 */
export class MeetingUploader {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private again = false
  private failedPasses = 0
  private disposed = false

  constructor(private readonly deps: MeetingUploaderDeps) {}

  /** Sends soon, gathering lines; while Sim is out of reach, at the next retry. */
  schedule(): void {
    if (this.failedPasses === 0) this.setTimer(BATCH_DELAY_MS)
  }

  sendNow(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    void this.run()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
  }

  private setTimer(delayMs: number): void {
    if (this.disposed || this.timer) return
    this.timer = setTimeout(() => this.sendNow(), delayMs)
  }

  private async run(): Promise<void> {
    if (this.disposed) return
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    let failure: MeetingRequestError | null
    do {
      this.again = false
      failure = await this.sendAll()
      if (this.disposed) return
    } while (this.again)
    this.running = false

    this.failedPasses = failure ? this.failedPasses + 1 : 0
    if (failure) {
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
      const request = lines.length > 0 ? 'lines' : 'stop'
      if (request === 'stop' && meeting.stage === 'ended') {
        outbox.remove(id)
        this.deps.onSettled(id)
        return null
      }
      if (request === 'stop' && meeting.stage !== 'stopping') return null
      try {
        if (request === 'lines') {
          // A number must be on disk before Sim sees it, or a crash would use it twice.
          await outbox.saved()
          const { accepted, reused } = await client.append(meeting, lines)
          if (this.disposed) return null
          if (accepted.length === 0 && reused.length === 0) {
            return new MeetingRequestError('failed', 'Sim took none of the lines')
          }
          outbox.dropLines(id, accepted)
          outbox.renumber(id, reused)
        } else {
          await client.stop(meeting, meeting.capture)
          if (this.disposed) return null
          outbox.setStage(id, 'stopped')
          this.deps.onSettled(id)
          return null
        }
      } catch (error) {
        if (this.disposed) return null
        if (!(error instanceof MeetingRequestError)) {
          logger.error('Could not send meeting lines', { error: getErrorMessage(error) })
          return new MeetingRequestError('failed', getErrorMessage(error))
        }
        const seqs = lines.map((line) => line.seq)
        const handled =
          !error.transient && (await this.deps.onRefused(error, { meetingId: id, request, seqs }))
        if (!handled) return error
      }
    }
  }
}
