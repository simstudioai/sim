import {
  MeetingRequestError,
  type MeetingSummaryState,
  type MeetingTarget,
} from '@/main/meetings/client'

const CHECK_MS = 5_000
const SLOW_CHECK_MS = 20_000
/** Most summaries are written within this. */
const SLOW_AFTER_MS = 60_000
/** Longer than Sim's three tries of five minutes each. */
const GIVE_UP_AFTER_MS = 20 * 60_000

interface SummaryWatchDeps {
  read(meeting: MeetingTarget): Promise<MeetingSummaryState>
  onWritten(meeting: MeetingTarget, title: string): void
  onFailed(meeting: MeetingTarget, title: string): void
}

/**
 * Waits for the summaries of meetings that just stopped, several at once when one follows another,
 * and tells of each once. A meeting too short for a summary, deleted or resumed is told of by
 * nothing, and so is one whose summary takes implausibly long.
 */
export class SummaryWatch {
  private readonly timers = new Map<string, NodeJS.Timeout>()

  constructor(private readonly deps: SummaryWatchDeps) {}

  start(meeting: MeetingTarget): void {
    this.stop(meeting.id)
    this.checkLater(meeting, Date.now())
  }

  /** The meeting goes on, so what it was waiting for is not coming. */
  stop(meetingId: string): void {
    clearTimeout(this.timers.get(meetingId))
    this.timers.delete(meetingId)
  }

  clear(): void {
    for (const meetingId of this.timers.keys()) this.stop(meetingId)
  }

  private checkLater(meeting: MeetingTarget, since: number): void {
    const timer = setTimeout(
      () => void this.check(meeting, since, timer),
      Date.now() - since < SLOW_AFTER_MS ? CHECK_MS : SLOW_CHECK_MS
    )
    this.timers.set(meeting.id, timer)
  }

  private async check(meeting: MeetingTarget, since: number, timer: NodeJS.Timeout): Promise<void> {
    const found = await this.deps
      .read(meeting)
      .catch((error: unknown) =>
        error instanceof MeetingRequestError && !error.transient ? null : undefined
      )
    // Stopped, or begun again, while Sim was being asked.
    if (this.timers.get(meeting.id) !== timer) return
    // Only Sim can say that it is late: this Mac may have been asleep or offline all along.
    const late = Date.now() - since > GIVE_UP_AFTER_MS
    if (found === undefined || (found?.status === 'waiting' && !late)) {
      this.checkLater(meeting, since)
      return
    }
    this.stop(meeting.id)
    if (found?.status === 'written') this.deps.onWritten(meeting, found.title)
    if (found?.status === 'failed') this.deps.onFailed(meeting, found.title)
  }
}
