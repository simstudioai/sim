import type { UpcomingEvent } from '@/main/meetings/client'

/** Sim lists what begins within 15 minutes, so each meeting is seen at least 5 minutes ahead. */
const CHECK_MS = 10 * 60_000
/** How long before a meeting begins the person is offered to record it. */
const OFFER_BEFORE_MS = 60_000

interface CalendarWatchDeps {
  /** The meetings on the person's calendar about to begin; throws when Sim cannot say. */
  read(): Promise<UpcomingEvent[]>
  /** A meeting is about to begin; whether it was offered. One not offered is tried at the next look. */
  onStarting(event: UpcomingEvent): boolean
  /** A meeting that was about to begin has ended. */
  onEnded(event: UpcomingEvent): void
}

interface Watched {
  event: UpcomingEvent
  timer: NodeJS.Timeout
  offered: boolean
}

const keyOf = ({ provider, calendarId, eventId, startsAt }: UpcomingEvent) =>
  `${provider} ${calendarId} ${eventId} ${startsAt}`

/**
 * Looks at the person's calendar every few minutes, and as the Mac wakes, for meetings about to
 * begin, and says when each does and ends. Nothing it reads outlives the meeting.
 */
export class CalendarWatch {
  private readonly watched = new Map<string, Watched>()
  private checkTimer: NodeJS.Timeout | null = null
  /** Goes up each time it starts or stops, so a check from before says nothing. */
  private generation = 0
  private running = false

  constructor(private readonly deps: CalendarWatchDeps) {}

  start(): void {
    if (this.running) return
    this.running = true
    void this.check()
  }

  stop(): void {
    this.running = false
    this.generation += 1
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.checkTimer = null
    for (const { timer } of this.watched.values()) clearTimeout(timer)
    this.watched.clear()
  }

  /** Looks again now, as timers may have slept through what was due. */
  wake(): void {
    if (!this.running) return
    // Timers stand still while the Mac sleeps, so a meeting may have ended without its timer firing.
    this.endPast()
    void this.check()
  }

  /** Whether a meeting the person was offered to record is under way. */
  isOffered(): boolean {
    return [...this.watched.values()].some(({ offered }) => offered)
  }

  private endPast(): void {
    const now = Date.now()
    for (const [key, { event, offered }] of this.watched) {
      if (offered && event.endsAt <= now) this.end(key)
    }
  }

  private async check(): Promise<void> {
    this.endPast()
    if (this.checkTimer) clearTimeout(this.checkTimer)
    this.checkTimer = setTimeout(() => void this.check(), CHECK_MS)
    const generation = this.generation
    let events: UpcomingEvent[]
    try {
      events = await this.deps.read()
    } catch {
      // No calendar, Sim unreachable, or meetings turned off: the next check may say otherwise.
      return
    }
    if (generation !== this.generation) return
    const found = new Map(events.map((event) => [keyOf(event), event]))
    for (const [key, watched] of this.watched) {
      // Moved or taken off the calendar since, unless it was already offered.
      if (watched.offered || found.has(key)) continue
      clearTimeout(watched.timer)
      this.watched.delete(key)
    }
    for (const [key, event] of found) {
      const watched = this.watched.get(key)
      if (watched?.offered) continue
      if (watched) clearTimeout(watched.timer)
      const timer = setTimeout(
        () => this.offer(key),
        Math.max(0, event.startsAt - OFFER_BEFORE_MS - Date.now())
      )
      this.watched.set(key, { event, timer, offered: false })
    }
  }

  private offer(key: string): void {
    const watched = this.watched.get(key)
    if (!watched) return
    const { event } = watched
    // Over before the Mac woke to offer it.
    if (event.endsAt <= Date.now()) {
      this.watched.delete(key)
      return
    }
    if (!this.deps.onStarting(event)) return
    watched.offered = true
    watched.timer = setTimeout(() => this.end(key), Math.max(0, event.endsAt - Date.now()))
  }

  private end(key: string): void {
    const watched = this.watched.get(key)
    if (!watched) return
    clearTimeout(watched.timer)
    this.watched.delete(key)
    this.deps.onEnded(watched.event)
  }
}
