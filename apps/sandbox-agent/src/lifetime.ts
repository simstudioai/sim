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

  /**
   * Keeps the sandbox alive at least `ttlMs` from now, unless the deadline is already later, and
   * returns the milliseconds remaining. Durations rather than instants keep the app's and the
   * pod's clocks from having to agree. Once the deadline has passed the sandbox is shutting down,
   * so a renewal changes nothing and reports 0.
   */
  extend(ttlMs: number): number {
    // The expiry timer can lag its deadline; a deadline already past ends the sandbox now.
    if (this.deadlineMs !== undefined && this.deadlineMs <= Date.now()) this.arm()
    if (this.expired) return 0
    const requested = Date.now() + ttlMs
    if (this.deadlineMs === undefined || requested > this.deadlineMs) {
      this.deadlineMs = requested
      this.arm()
    }
    return Math.max(0, this.deadlineMs - Date.now())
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
