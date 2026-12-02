/** `setTimeout` cannot wait longer than this; a longer deadline is re-armed in steps. */
const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * The sandbox's self-termination deadline. It only ever moves later, so two callers extending
 * for different durations can never shorten each other's lease. When it passes, `onExpire` runs
 * once.
 */
export class Lifetime {
  private timer?: ReturnType<typeof setTimeout>
  private expired = false

  constructor(
    private deadlineMs: number | undefined,
    private readonly onExpire: () => void
  ) {
    this.arm()
  }

  get expiresAtMs(): number | undefined {
    return this.deadlineMs
  }

  /** Moves the deadline to `expiresAtMs` unless it is already later; returns the deadline in force. */
  extend(expiresAtMs: number): number {
    if (this.deadlineMs === undefined || expiresAtMs > this.deadlineMs) {
      this.deadlineMs = expiresAtMs
      this.arm()
    }
    return this.deadlineMs
  }

  private arm(): void {
    clearTimeout(this.timer)
    if (this.deadlineMs === undefined || this.expired) return
    const remaining = this.deadlineMs - Date.now()
    if (remaining <= 0) {
      this.expired = true
      this.onExpire()
      return
    }
    this.timer = setTimeout(() => this.arm(), Math.min(remaining, MAX_TIMER_MS))
  }
}
