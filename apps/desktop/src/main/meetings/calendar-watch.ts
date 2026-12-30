import type { UpcomingEvent, UpcomingEvents } from '@/main/meetings/client'

/** Sim lists what begins within 15 minutes, so each meeting is seen at least 5 minutes ahead. */
const CHECK_MS = 10 * 60_000
/** How long before a meeting begins the person is offered to record it. */
const OFFER_BEFORE_MS = 60_000

interface CalendarWatchDeps {
  /** The meetings on the person's calendar about to begin; throws when Sim cannot say. */
  read(): Promise<UpcomingEvents>
  /** Offers to record a meeting about to begin; false when it cannot be offered now. */
  onStarting(event: UpcomingEvent): boolean
  /** A meeting that was about to begin has ended. */
  onEnded(event: UpcomingEvent): void
}

interface Watched {
  event: UpcomingEvent
  /** Fires when its offer is due, and from then on when the meeting ends. */
  timer?: NodeJS.Timeout
  /** Its offer is due: it has begun, or is about to. */
  due: boolean
  /** The person was offered to record it. */
  offered: boolean
}

/** One occurrence of an event, as the calendar names it. */
export const eventKey = ({ provider, calendarId, eventId, startsAt }: UpcomingEvent) =>
  `${provider} ${calendarId} ${eventId} ${startsAt}`

/**
 * Looks at the person's calendar every few minutes, and as the Mac wakes, for meetings about to
 * begin, and offers each once as it does. A meeting that cannot be offered then, as while
 * recording, waits until {@link CalendarWatch.retry} or its end. Nothing it reads outlives the
 * meeting.
 */
export class CalendarWatch {
  private readonly watched = new Map<string, Watched>()
  private checkTimer: NodeJS.Timeout | null = null
  /** Goes up with each read, and as it stops, so only the newest read is acted on. */
  private reads = 0
  private running = false

  constructor(private readonly deps: CalendarWatchDeps) {}

  start(): void {
    if (this.running) return
    this.running = true
    void this.check()
  }

  stop(): void {
    this.running = false
    this.reads += 1
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.checkTimer = null
    for (const { timer } of this.watched.values()) clearTimeout(timer)
    this.watched.clear()
  }

  /** Looks again now, as timers stand still while the Mac sleeps. */
  wake(): void {
    if (!this.running) return
    this.endPast()
    void this.check()
  }

  /** Whether a meeting the person was offered to record is under way. */
  isOffered(): boolean {
    return [...this.watched.values()].some(({ offered }) => offered)
  }

  /** Offers the soonest meeting under way that could not be offered, now that one may be. */
  retry(): void {
    const waiting = [...this.watched.values()]
      .filter(({ due, offered }) => due && !offered)
      .sort((a, b) => a.event.startsAt - b.event.startsAt)
    for (const watched of waiting) {
      if (this.tryOffer(watched)) return
    }
  }

  private endPast(): void {
    const now = Date.now()
    for (const [key, { event }] of this.watched) {
      if (event.endsAt <= now) this.end(key)
    }
  }

  private async check(): Promise<void> {
    this.endPast()
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.checkTimer = setTimeout(() => void this.check(), CHECK_MS)
    const read = ++this.reads
    let upcoming: UpcomingEvents
    try {
      upcoming = await this.deps.read()
    } catch {
      // No calendar, Sim unreachable, or meetings turned off: the next check may say otherwise.
      return
    }
    if (read !== this.reads) return
    const found = new Map(upcoming.events.map((event) => [eventKey(event), event]))
    for (const [key, watched] of this.watched) {
      const event = found.get(key)
      if (event) {
        // Its end may have moved, and a timer may have slept through what was due.
        watched.event = event
        this.arm(key, watched)
      } else if (!watched.due && upcoming.complete) {
        // Moved or taken off the calendar before it began. Sim stops listing one soon after, and
        // leaves out those of a calendar it cannot reach.
        clearTimeout(watched.timer)
        this.watched.delete(key)
      }
    }
    for (const [key, event] of found) {
      if (this.watched.has(key)) continue
      const watched: Watched = { event, due: false, offered: false }
      this.watched.set(key, watched)
      this.arm(key, watched)
    }
  }

  private arm(key: string, watched: Watched): void {
    clearTimeout(watched.timer)
    const { due, event } = watched
    const at = due ? event.endsAt : event.startsAt - OFFER_BEFORE_MS
    watched.timer = setTimeout(
      () => (watched.due ? this.end(key) : this.begin(key, watched)),
      Math.max(0, at - Date.now())
    )
  }

  private begin(key: string, watched: Watched): void {
    watched.due = true
    this.arm(key, watched)
    // Over before the Mac woke to offer it; its end comes next.
    if (watched.event.endsAt > Date.now()) this.tryOffer(watched)
  }

  private tryOffer(watched: Watched): boolean {
    if (!this.deps.onStarting(watched.event)) return false
    watched.offered = true
    return true
  }

  private end(key: string): void {
    const watched = this.watched.get(key)
    if (!watched) return
    clearTimeout(watched.timer)
    this.watched.delete(key)
    this.deps.onEnded(watched.event)
  }
}
