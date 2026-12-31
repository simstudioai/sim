import type { CalendarEventReference, UpcomingEvent, UpcomingEvents } from '@/main/meetings/client'

/** Sim lists what begins within 15 minutes, so each meeting is seen at least 5 minutes ahead. */
const CHECK_MS = 10 * 60_000
/** A look that failed, as on waking before the network is back, is tried again this soon. */
const RECHECK_MS = 60_000
/** How long before a meeting begins the person is offered to record it. */
const OFFER_BEFORE_MS = 60_000
/** A recording is of a meeting under way or beginning this soon after it starts, as Sim links it. */
const RECORDING_OF_MS = 15 * 60_000
/** The longest a timer waits; one set for longer fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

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
  /** The person was offered to record it, or recorded it. */
  offered: boolean
}

/** The recording there is now, and the meeting it is of. */
interface Recorded {
  /** When it began. */
  from: number
  /** The meeting it was asked for from its offer, if it was. */
  askedFor: CalendarEventReference | null
  /** The key of the meeting it is of, once found; null when none could be told apart. */
  meetingKey?: string | null
}

/** Whether a recording that began then may be of this meeting: under way, or beginning soon. */
const mayBeRecordedBy = ({ startsAt, endsAt }: UpcomingEvent, recordingFrom: number) =>
  recordingFrom < endsAt && startsAt - recordingFrom <= RECORDING_OF_MS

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
  /** The meeting the person last asked to record from its offer; null when they asked otherwise. */
  private askedFor: CalendarEventReference | null = null
  /** The recording there is now; null while there is none. */
  private recorded: Recorded | null = null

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

  /** The person asked to record, from a meeting's offer, or otherwise. */
  recordAsked(event: CalendarEventReference | null): void {
    this.askedFor = event
  }

  /** The recording there is now began then, or there is none. */
  recording(startedAt: number | null): void {
    this.recorded = startedAt === null ? null : { from: startedAt, askedFor: this.askedFor }
    this.findRecorded()
  }

  /** Whether a meeting the person was offered to record, or recorded, is under way. */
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
      // No calendar, Sim unreachable, or meetings turned off: a look soon may say otherwise.
      if (read === this.reads) {
        if (this.checkTimer) clearTimeout(this.checkTimer)
        this.checkTimer = setTimeout(() => void this.check(), RECHECK_MS)
        // Until then what it knew stands, on time though the Mac slept.
        for (const [key, watched] of this.watched) this.arm(key, watched)
      }
      return
    }
    if (read !== this.reads) return
    const found = new Map(upcoming.events.map((event) => [eventKey(event), event]))
    for (const [key, watched] of this.watched) {
      const event = found.get(key)
      // Its end may have moved.
      if (event) watched.event = event
      else if (!watched.due && upcoming.complete) {
        // Moved or taken off the calendar before it began. Sim stops listing one soon after, and
        // leaves out those of a calendar it cannot reach.
        clearTimeout(watched.timer)
        this.watched.delete(key)
        continue
      }
      // A timer may have slept through what was due.
      this.arm(key, watched)
    }
    for (const [key, event] of found) {
      if (this.watched.has(key)) continue
      const watched: Watched = { event, due: false, offered: key === this.recorded?.meetingKey }
      this.watched.set(key, watched)
      this.arm(key, watched)
    }
    this.findRecorded()
  }

  /**
   * Counts the meeting the recording is of as offered, so one stopped early is not offered again,
   * even after the watch restarts.
   */
  private findRecorded(): void {
    const { recorded } = this
    if (!recorded || recorded.meetingKey !== undefined) return
    recorded.meetingKey = this.meetingRecorded(recorded)
    const watched = recorded.meetingKey && this.watched.get(recorded.meetingKey)
    if (watched) watched.offered = true
  }

  /**
   * The key of the meeting a recording is of, as Sim links it: the one it was offered as, or else
   * the one beginning nearest its start; null for two as near, and undefined while none is listed.
   * Any other meeting, as one right after, is still offered.
   */
  private meetingRecorded({ from, askedFor }: Recorded): string | null | undefined {
    const candidates = [...this.watched].filter(([, { event }]) => mayBeRecordedBy(event, from))
    if (candidates.length === 0) return undefined
    const asked =
      askedFor &&
      candidates.find(
        ([, { event }]) =>
          event.provider === askedFor.provider &&
          event.calendarId === askedFor.calendarId &&
          event.eventId === askedFor.eventId
      )
    if (asked) return asked[0]
    const distance = ([, { event }]: [string, Watched]) => Math.abs(event.startsAt - from)
    const [nearest, next] = candidates.sort((a, b) => distance(a) - distance(b))
    return next && distance(next) === distance(nearest) ? null : nearest[0]
  }

  /** Sets what comes next for a meeting to happen when it is due, or now if it already is. */
  private arm(key: string, watched: Watched): void {
    clearTimeout(watched.timer)
    const { due, event } = watched
    const at = due ? event.endsAt : event.startsAt - OFFER_BEFORE_MS
    const waitMs = at - Date.now()
    const next = () => (watched.due ? this.end(key) : this.begin(key, watched))
    // A look that comes as an offer is due must not put it off by setting its timer again.
    if (waitMs <= 0) next()
    else if (waitMs > MAX_TIMER_MS)
      watched.timer = setTimeout(() => this.arm(key, watched), MAX_TIMER_MS)
    else watched.timer = setTimeout(next, waitMs)
  }

  private begin(key: string, watched: Watched): void {
    watched.due = true
    this.arm(key, watched)
    // Over before the Mac woke to offer it, or recorded already; its end comes next.
    if (!watched.offered && watched.event.endsAt > Date.now()) this.tryOffer(watched)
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
