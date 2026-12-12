/** How far the clock may run ahead of the sound before the sound is taken to have skipped. */
const SKIP_MS = 250
/** Chunks over which it must stay ahead: one late chunk is only a busy page. */
const SKIP_WINDOW = 20

/**
 * Says when each chunk of a track was heard. Chunks follow each other exactly, as the sound did,
 * unless the meeting's clock shows that some is missing, as it is after the Mac sleeps.
 */
export class ChunkPlacer {
  private nextMs: number | null = null
  private seen = 0
  private leastAheadMs = Number.POSITIVE_INFINITY

  /** The meeting time a chunk starts at, given the meeting time it arrived at. */
  place(durationMs: number, arrivedMs: number): number {
    if (this.nextMs === null) {
      this.nextMs = Math.max(0, arrivedMs - durationMs)
    } else {
      this.leastAheadMs = Math.min(this.leastAheadMs, arrivedMs - durationMs - this.nextMs)
      this.seen += 1
      if (this.seen === SKIP_WINDOW) {
        if (this.leastAheadMs > SKIP_MS) this.nextMs += this.leastAheadMs
        this.seen = 0
        this.leastAheadMs = Number.POSITIVE_INFINITY
      }
    }
    const startMs = this.nextMs
    this.nextMs = startMs + durationMs
    return startMs
  }
}

/** Turns a speech-to-text session's times, which count the sound sent to it, into meeting times. */
export class AudioTimeline {
  private readonly spans: { sentMs: number; meetingMs: number }[] = []
  private sentMs = 0

  /** Records that sound heard at `meetingMs` was sent next. */
  add(meetingMs: number, durationMs: number): void {
    const last = this.spans.at(-1)
    if (!last || Math.abs(last.meetingMs + this.sentMs - last.sentMs - meetingMs) > 1) {
      this.spans.push({ sentMs: this.sentMs, meetingMs })
    }
    this.sentMs += durationMs
  }

  /** `edge` settles a time where two stretches meet: the end of one, or the start of the next. */
  toMeeting(sessionMs: number, edge: 'start' | 'end'): number {
    const at = Math.min(Math.max(sessionMs, 0), this.sentMs)
    const reached = this.spans.filter(({ sentMs }) =>
      edge === 'start' ? sentMs <= at : sentMs < at
    )
    const span = reached.at(-1) ?? this.spans[0]
    return span ? span.meetingMs + (at - span.sentMs) : 0
  }

  /** The meeting time of the last sound sent. */
  get endMs(): number {
    return this.toMeeting(this.sentMs, 'end')
  }
}
