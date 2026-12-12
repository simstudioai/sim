/**
 * Time since a meeting started, unmoved by changes to the system clock. The clock it runs on may
 * stand still while the Mac sleeps, so the time asleep is taken from the system clock instead.
 */
export class MeetingClock {
  private anchor = performance.now()
  private suspended: { elapsedMs: number; at: number } | null = null

  constructor(private base = 0) {}

  now(): number {
    return this.base + (performance.now() - this.anchor)
  }

  /** Moves the clock to a meeting time, and never back. */
  private sync(elapsedMs: number): void {
    this.base = Math.max(this.now(), elapsedMs)
    this.anchor = performance.now()
  }

  suspend(): void {
    this.suspended = { elapsedMs: this.now(), at: Date.now() }
  }

  resume(): void {
    if (!this.suspended) return
    const { elapsedMs, at } = this.suspended
    this.suspended = null
    this.sync(elapsedMs + (Date.now() - at))
  }
}
