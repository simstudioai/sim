import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import {
  loudestSample,
  SILENCE_PEAK,
  type SpeechConnection,
  type SpeechSegment,
  type SpeechSession,
  type SpeechSessionEvents,
  type SpokenWord,
} from '@sim/speech-protocol'
import { generateShortId } from '@sim/utils/id'
import { backoffWithJitter } from '@sim/utils/retry'
import { AudioTimeline } from '@/renderer/recorder/audio-timeline'
import {
  type CaptureEvent,
  MEETING_SAMPLE_RATE,
  type NoSpeechSession,
} from '@/shared/meeting-capture'

const MINUTE_MS = 60_000
/** Sound is held, in memory only, for at most this long; what does not fit becomes a gap. */
const MAX_HELD_MS = 30_000
const CONNECT_TIMEOUT_MS = 10_000
const RETRY_MS = 1_000
/** Asking is cheap and opening is not: Sim gives out only so many sessions an hour. */
const MAX_ASK_RETRY_MS = 5_000
const MAX_OPEN_RETRY_MS = 30_000
/** A session lost sooner than this counts against the next one, which waits longer. */
const STABLE_MS = 30_000
/**
 * What was held is sent at two and a half times the speed of speech, as far as the network takes
 * it. ElevenLabs sets no limit it tells of, but hangs up on whoever sends too much at once.
 */
const PUMP_MS = 100
const PUMPED_SOUND_MS = 250
/** ElevenLabs hangs up on whoever has it settle things too often, and does it worse the more. */
const FLUSH_GAP_MS = 5_000
const MAX_BACKLOG_BYTES = 64 * 1024
/**
 * Sound unanswered for this long is not arriving. What the network says it took is no sign of
 * that: the system goes on taking sound for a connection that is gone. Well under `MAX_HELD_MS`,
 * so that all of it can be sent again.
 */
const UNANSWERED_MS = 10_000
/** Past this, what was sent last may not have arrived: answers come every few seconds. */
const DOUBTFUL_MS = 5_000
/** How many silent chunks are kept from before something is said. */
const SILENT_LEAD = 2
/** How much of a session's allowed length is used, leaving time to fail at replacing it. */
const ROTATE_AFTER_SHARE = 0.75
/**
 * Sessions Sim gives that never become ready for this long, with sound to send, are not going to:
 * the track is said to be untranscribed, though it goes on trying.
 */
const NEVER_READY_MS = 2 * MINUTE_MS
const ROTATE_RETRY_MS = MINUTE_MS
/** How long the old and new sessions both listen. */
const OVERLAP_MS = 1_000
/** How long a finished session may take to say what it last heard. */
const LAST_WORDS_MS = 1_500
/** A settled segment within this of the last one ends the wait. */
const LAST_WORDS_QUIET_MS = 300
/** Two sessions place the same words within about this of each other. */
const SAME_TIME_MS = 500

interface HeldChunk {
  startMs: number
  endMs: number
  samples: Int16Array
  silent: boolean
  sent: boolean
}

interface SpeechTrackDeps {
  track: DesktopMeetingTrack
  openSession(track: DesktopMeetingTrack): Promise<SpeechSession | NoSpeechSession>
  connect(session: SpeechSession, events: SpeechSessionEvents): SpeechConnection
  emit(event: CaptureEvent): void
  /** The meeting's key terms as Sim last gave them; null until it has. */
  keyterms(): readonly string[] | null
}

/**
 * What a session reported whose sound is still held, so that it may be heard again by another: a
 * word, known by its text near where it was said, or a turn, known by where it lies.
 */
interface Reported {
  session: string
  fromMs: number
  untilMs: number
  word?: string
  /** Sessions that took it for a word of their own, each of which it answers for once. */
  matchedBy?: Set<string>
}

const within = (ms: number, { fromMs, untilMs }: Reported) => ms >= fromMs && ms < untilMs

/** How far a moment is from what was reported; 0 within it. */
const distance = (ms: number, { fromMs, untilMs }: Reported) =>
  ms < fromMs ? fromMs - ms : ms >= untilMs ? ms - untilMs : 0

/** A session, with the part of the meeting that is its own to transcribe. */
class Listener {
  /** Unlike any other session's, so nothing said of one is ever taken for another. */
  readonly id = generateShortId()
  readonly timeline = new AudioTimeline()
  connection: SpeechConnection | null = null
  ready = false
  /** When to replace it. */
  rotateAfterMs = 0
  /** Where a session that overlaps another begins and ends, in meeting time. */
  fromMs = Number.NEGATIVE_INFINITY
  untilMs = Number.POSITIVE_INFINITY
  /** When what is now being said began. */
  segmentStartMs: number | null = null
  onSettled: (() => void) | null = null
  /** Whether Sim gave it a session. */
  given = false
  /** How long Sim asked to be left alone, when it had no session to give. */
  retryAfterMs = 0
  /** Sound let go of that it heard words in, and has yet to settle. */
  unsettled: { startMs: number; endMs: number } | null = null
  /**
   * What it heard past where a pending hand-over would end it: its successor's to report, unless
   * the hand-over is given up, when it is this session's after all.
   */
  deferred: SetAside[] = []
  /** Speakers named for set-aside segments, by index, told once those are reported. */
  readonly deferredSpeakers = new Map<number, string>()
  /** Segments it set aside wholly that a successful hand-over left to its successor. */
  readonly handedOver = new Set<number>()
  /** The last segment it settled, while its speaker is still to come. */
  speakerOwed: number | null = null

  send(chunk: HeldChunk): void {
    this.timeline.add(chunk.startMs, chunk.endMs - chunk.startMs)
    this.connection?.sendAudio(chunk.samples)
  }

  /** Whether more can be sent: `gone` once nothing sent seems to arrive. */
  get room(): 'yes' | 'no' | 'gone' {
    const { connection } = this
    if (!connection) return 'no'
    if (connection.unansweredMs >= UNANSWERED_MS) return 'gone'
    return connection.backlog < MAX_BACKLOG_BYTES ? 'yes' : 'no'
  }

  /** Whether a stretch of this session's sound, by its middle, is this session's to report. */
  owns(startMs: number, endMs: number): boolean {
    const middle = this.middle(startMs, endMs)
    return middle >= this.fromMs && middle < this.untilMs
  }

  /** Whether a stretch of this session's sound, by its middle, lies past where it hands over. */
  hearsPast(startMs: number, endMs: number): boolean {
    return this.middle(startMs, endMs) >= this.untilMs
  }

  middle(startMs: number, endMs: number): number {
    return this.timeline.toMeeting((startMs + endMs) / 2, 'start')
  }

  /** The words of a segment that are this session's to report. */
  own(words: SpokenWord[]): SpokenWord[] {
    return words.filter(({ startMs, endMs }) => this.owns(startMs, endMs))
  }
}

/** What of a segment a session set aside; `rest` when the segment was split at the boundary. */
type SetAside = SpeechSegment & { rest?: boolean }

/** What of a segment lies past where its session hands over, by its words or else its bounds. */
function pastHandover(listener: Listener, segment: SpeechSegment): SetAside | null {
  if (segment.words?.some(({ spoken }) => spoken)) {
    const past = segment.words.filter(({ startMs, endMs }) => listener.hearsPast(startMs, endMs))
    const spokenPast = past.filter(({ spoken }) => spoken).length
    if (spokenPast === 0) return null
    const rest = spokenPast < segment.words.filter(({ spoken }) => spoken).length
    return { ...segment, text: textOf(past), words: past, rest }
  }
  if (segment.startMs === undefined || segment.endMs === undefined) return null
  return listener.hearsPast(segment.startMs, segment.endMs) ? segment : null
}

const textOf = (words: SpokenWord[]) =>
  words
    .map((word) => word.text)
    .join('')
    .trim()

const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * Turns one track's sound into lines. It opens a speech-to-text session once there is something to
 * hear, replaces it when it drops or grows old, and repeats to the new one whatever the old one
 * had not settled.
 */
export class SpeechTrack {
  private held: HeldChunk[] = []
  /** What sessions reported while another had the meeting, its sound still held: see {@link Reported}. */
  private reported: Reported[] = []
  /** Sound that was let go before any session heard it. */
  private lost: { startMs: number; endMs: number } | null = null
  private listener: Listener | null = null
  /** The session about to replace `listener`. */
  private successor: Listener | null = null
  private readonly retiring = new Set<Listener>()
  private lastLine: { text: string; endMs: number; session: string } | null = null
  private failures = 0
  private flushedAt = Number.NEGATIVE_INFINITY
  /** Waiting to try for a session again, until this fires. */
  private backoff: ReturnType<typeof setTimeout> | null = null
  /** Waiting to send more of what is held. */
  private pumping = false
  /** Said to be reconnecting. */
  private troubled = false
  /** Said to be untranscribed: sessions given have not become ready for {@link NEVER_READY_MS}. */
  private stuck = false
  /** The meeting time since which sessions Sim gave have not become ready; null while one is. */
  private unreadySinceMs: number | null = null
  /** The meeting time up to which it has heard. */
  private heardMs = 0
  /** What it made of the meeting, said once it is over. */
  private readonly made = { lines: 0, sessions: 0, loudestSample: 0 }
  private over = false
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(private readonly deps: SpeechTrackDeps) {}

  /** Takes the next sound heard, and its loudest sample when that is known already. */
  push(samples: Int16Array, startMs: number, loudest = loudestSample(samples)): void {
    if (this.over) return
    const endMs = startMs + (samples.length / MEETING_SAMPLE_RATE) * 1_000
    this.made.loudestSample = Math.max(this.made.loudestSample, loudest)
    this.heardMs = endMs
    this.held.push({ startMs, endMs, samples, silent: loudest < SILENCE_PEAK, sent: false })
    this.letGo()
    if (this.listener) this.pump()
    else this.wake()
  }

  /** Lets go of what is held in vain: silence before anything is said, and what does not fit. */
  private letGo(): void {
    const { held } = this
    const endMs = held.at(-1)?.endMs ?? 0
    while (held.length > 0 && endMs - held[0].startMs > MAX_HELD_MS) {
      const dropped = held.shift()
      if (dropped) this.letGoOf(dropped)
    }
    while (held.length > SILENT_LEAD && held.slice(0, SILENT_LEAD + 1).every((c) => c.silent)) {
      held.shift()
    }
  }

  /** Sound that can no longer be sent again, and is missing from the transcript unless it was. */
  private letGoOf(chunk: HeldChunk): void {
    const { listener } = this
    if (!chunk.sent) this.lose(chunk)
    else if (listener && listener.segmentStartMs !== null) {
      const startMs = listener.unsettled?.startMs ?? chunk.startMs
      listener.unsettled = { startMs, endMs: chunk.endMs }
    }
  }

  /** Sends what is held and unsent, as fast as it should go, and the rest in a moment. */
  private pump(soundMs = PUMPED_SOUND_MS): void {
    const { listener } = this
    if (!listener?.ready || this.pumping) return
    let leftMs = soundMs
    for (const chunk of this.held) {
      if (chunk.sent) continue
      const { room } = listener
      if (room === 'gone') {
        this.lostListener(listener)
        return
      }
      if (leftMs <= 0 || room === 'no') {
        this.pumping = true
        this.after(PUMP_MS, () => {
          this.pumping = false
          this.pump()
        })
        return
      }
      chunk.sent = true
      listener.send(chunk)
      if (this.successor?.ready) this.successor.send(chunk)
      leftMs -= chunk.endMs - chunk.startMs
    }
  }

  /** Opens a session, if there is something for one to hear. */
  private wake(): void {
    if (this.over || this.listener) return
    // Once it is trying to get one back it goes on, so that a lull does not look like an outage.
    if (!this.troubled && this.held.every((chunk) => chunk.silent)) return
    if (this.backoff !== null) this.trouble()
    else void this.reconnect()
  }

  private trouble(): void {
    if (this.troubled) return
    this.troubled = true
    this.report()
  }

  /** Says whether what is heard is being transcribed. */
  report(): void {
    const status = !this.troubled ? 'live' : this.stuck ? 'untranscribed' : 'reconnecting'
    this.deps.emit({ type: 'track', track: this.deps.track, status })
  }

  /** Tries for a session at once, after it was said to be untranscribed; nothing otherwise. */
  retry(): void {
    if (this.over || !this.stuck) return
    this.stuck = false
    this.unreadySinceMs = null
    this.report()
    if (this.listener) return
    // In place of the wait, never beside it: two would each try for a session.
    if (this.backoff !== null) this.clear(this.backoff)
    this.backoff = null
    void this.reconnect()
  }

  /**
   * Has the sessions listening now listen for the meeting's key terms; each later one does once it
   * is ready. A session that has them already is sent nothing.
   */
  applyKeyterms(): void {
    for (const listener of [this.listener, this.successor]) {
      if (listener?.ready) this.tellKeyterms(listener.connection)
    }
  }

  private tellKeyterms(connection: SpeechConnection | null): void {
    const terms = this.deps.keyterms()
    if (terms) connection?.updateKeyterms?.(terms)
  }

  /** Settles what is being said right now, if anything is. */
  async flush(): Promise<void> {
    const { listener } = this
    if (!listener?.ready) return
    this.pumpAll()
    const now = performance.now()
    if (listener.segmentStartMs === null || now - this.flushedAt < FLUSH_GAP_MS) return
    this.flushedAt = now
    await this.lastWords(listener, 'flush')
  }

  /** Ends the track once its last words are in. */
  async finish(): Promise<void> {
    if (this.over) return
    this.over = true
    const { listener, successor } = this
    // Stopping ends a pending hand-over; the session it was to replace settles all it heard.
    if (listener && successor) {
      this.drop(successor)
      this.abandonHandover(listener)
    }
    if (listener?.ready) {
      this.pumpAll()
      // It goes out only after the session was told to settle what it has.
      const late = this.held.filter((chunk) => !chunk.sent)
      await this.lastWords(listener, 'end')
      // Words it heard but has not settled, or sound that it may never have had.
      const cutShort =
        !listener.ready ||
        listener.segmentStartMs !== null ||
        (listener.connection?.unansweredMs ?? 0) >= DOUBTFUL_MS
      if (cutShort) {
        if (listener.unsettled) this.lose(listener.unsettled)
        for (const chunk of this.held) chunk.sent = false
      }
      for (const chunk of late) chunk.sent = false
    }
    for (const chunk of this.held) {
      if (!chunk.sent && !chunk.silent) this.lose(chunk)
    }
    this.reportLoss()
    this.deps.emit({ type: 'speech-summary', track: this.deps.track, ...this.made })
    this.close()
  }

  /** Sends all that the network will take. */
  private pumpAll(): void {
    this.pumping = false
    this.pump(Number.POSITIVE_INFINITY)
  }

  private close(): void {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    for (const listener of [this.listener, this.successor, ...this.retiring]) {
      if (listener) this.drop(listener)
    }
    this.held = []
  }

  private drop(listener: Listener): void {
    const stats = listener.connection?.speakerStats
    listener.connection?.close()
    listener.connection = null
    if (stats && stats.segments + stats.told > 0) {
      this.deps.emit({ type: 'speaker-stats', session: this.name(listener), ...stats })
    }
    listener.onSettled?.()
    this.retiring.delete(listener)
    if (this.listener === listener) this.listener = null
    if (this.successor === listener) this.successor = null
  }

  private after(ms: number, run: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      run()
    }, ms)
    this.timers.add(timer)
    return timer
  }

  private clear(timer: ReturnType<typeof setTimeout>): void {
    clearTimeout(timer)
    this.timers.delete(timer)
  }

  private lose({ startMs, endMs }: Pick<HeldChunk, 'startMs' | 'endMs'>): void {
    this.lost = { startMs: this.lost?.startMs ?? startMs, endMs }
  }

  private reportLoss(): void {
    if (!this.lost) return
    const startMs = Math.round(this.lost.startMs)
    const endMs = Math.round(this.lost.endMs)
    this.lost = null
    const { track } = this.deps
    this.deps.emit({ type: 'line', line: { track, kind: 'gap', text: '', startMs, endMs } })
  }

  private async reconnect(): Promise<void> {
    const listener = new Listener()
    this.listener = listener
    const opened = await this.connect(listener, () => this.lostListener(listener))
    if (this.listener !== listener) return
    if (!opened) {
      this.lostListener(listener)
      return
    }
    this.unreadySinceMs = null
    this.stuck = false
    if (this.troubled) {
      this.troubled = false
      this.report()
    }
    this.reportLoss()
    this.pump()
    this.after(STABLE_MS, () => {
      if (this.listener === listener) this.failures = 0
    })
    this.after(listener.rotateAfterMs, () => void this.rotate(listener))
  }

  private lostListener(listener: Listener): void {
    if (this.over || this.listener !== listener) return
    // What it set aside for a successor is already heard; reported, its sound need not go again.
    if (this.successor && Number.isFinite(listener.untilMs)) {
      this.abandonHandover(listener)
    }
    this.drop(listener)
    if (listener.unsettled) this.lose(listener.unsettled)
    // One begun to replace it has not heard what it missed, so a new one is told instead.
    if (this.successor) this.drop(this.successor)
    // None of what is held was settled, so the next session hears it all.
    for (const chunk of this.held) chunk.sent = false
    this.letGo()
    const maxMs = listener.given ? MAX_OPEN_RETRY_MS : MAX_ASK_RETRY_MS
    // Only sessions Sim gave: one it has none to give is Sim out of reach, which is reconnecting.
    const unreadyMs = this.heardMs - (this.unreadySinceMs ?? this.heardMs)
    if (listener.given && !this.stuck && unreadyMs >= NEVER_READY_MS) {
      this.stuck = true
      if (this.troubled) this.report()
    }
    this.failures += 1
    const delayMs = backoffWithJitter(this.failures, null, { baseMs: RETRY_MS, maxMs })
    this.backoff = this.after(Math.max(delayMs, listener.retryAfterMs), () => {
      this.backoff = null
      this.wake()
    })
    this.wake()
  }

  /** Opens a session for a listener; false when none could be had. */
  private async connect(listener: Listener, onClosed: () => void): Promise<boolean> {
    const session = await this.deps
      .openSession(this.deps.track)
      .catch((): NoSpeechSession => ({ retryAfterMs: null }))
    if (this.over) return false
    if (!('url' in session)) {
      listener.retryAfterMs = session.retryAfterMs ?? 0
      return false
    }
    listener.given = true
    // Time Sim had no session to give is reconnecting, not a session failing to become ready.
    if (this.listener === listener) this.unreadySinceMs ??= this.heardMs
    listener.rotateAfterMs = session.maxDurationMs * ROTATE_AFTER_SHARE
    return new Promise((resolve) => {
      let settled = false
      const fail = (reason: 'timed-out' | 'closed') => {
        clearTimeout(timeout)
        if (settled) return
        settled = true
        if (!this.over) this.deps.emit({ type: 'session-failed', track: this.deps.track, reason })
        resolve(false)
      }
      const timeout = setTimeout(() => {
        fail('timed-out')
        listener.connection?.close()
      }, CONNECT_TIMEOUT_MS)
      const connection = this.deps.connect(session, {
        replaysUnsettled: true,
        onReady: () => {
          clearTimeout(timeout)
          settled = true
          // Ended, or given up on, while connecting.
          if (this.over || (this.listener !== listener && this.successor !== listener)) {
            connection.close()
            resolve(false)
            return
          }
          listener.ready = true
          this.made.sessions += 1
          this.tellKeyterms(connection)
          resolve(true)
        },
        onClosed: () => {
          if (!listener.ready) {
            fail('closed')
            return
          }
          listener.ready = false
          listener.onSettled?.()
          this.retiring.delete(listener)
          onClosed()
        },
        onPartial: (text) => {
          listener.segmentStartMs ??= listener.timeline.endMs
          // Two listening at once would show the same words twice.
          if (this.listener === listener) {
            this.deps.emit({ type: 'partial', track: this.deps.track, text })
          }
        },
        onSegment: (segment) => {
          if (segment.index !== null) listener.speakerOwed = segment.index
          this.settle(listener, segment)
          listener.onSettled?.()
        },
        onSpeaker: (index, speaker) => {
          if (listener.speakerOwed === index) {
            listener.speakerOwed = null
            listener.onSettled?.()
          }
          if (speaker === null || listener.handedOver.has(index)) return
          const setAside = listener.deferred.find((segment) => segment.index === index)
          // A line still set aside has no place to take its speaker yet; the first part of one
          // split at the boundary was reported, and takes it now.
          if (setAside) listener.deferredSpeakers.set(index, speaker)
          // For a segment that made no line, the main process knows no such line and drops this.
          if (!setAside || setAside.rest) this.emitSpeaker(listener, index, speaker)
        },
        onSpeakersMerged: (from, to) => {
          for (const [index, speaker] of listener.deferredSpeakers) {
            if (speaker === from) listener.deferredSpeakers.set(index, to)
          }
          this.deps.emit({ type: 'speakers-merged', session: this.name(listener), from, to })
        },
        onSpeakerNames: (names) => {
          this.deps.emit({
            type: 'speaker-names',
            session: this.name(listener),
            names: Object.fromEntries(names),
          })
        },
        onKeytermsRejected: (reason) => {
          this.deps.emit({ type: 'keyterms-rejected', track: this.deps.track, reason })
        },
      })
      listener.connection = connection
    })
  }

  private name(listener: Listener): string {
    return `${this.deps.track}:${listener.id}`
  }

  private emitSpeaker(listener: Listener, index: number, speaker: string, rest = false): void {
    this.deps.emit({
      type: 'speaker',
      ref: this.ref(listener, index, rest),
      session: this.name(listener),
      speaker,
    })
  }

  /** A line's reference; the rest of a segment split at a hand-over is a line of its own. */
  private ref(listener: Listener, index: number, rest = false): string {
    return `${this.name(listener)}:${index}${rest ? ':rest' : ''}`
  }

  /** Hands over to a new session, both listening for a moment so that no word is cut in two. */
  private async rotate(old: Listener): Promise<void> {
    if (this.over || this.listener !== old || !old.ready) return
    if (old.segmentStartMs === null && this.held.every((chunk) => chunk.silent)) {
      // Nobody is talking, so there is nothing to hand over: the next words open a new one.
      this.drop(old)
      return
    }
    const next = new Listener()
    this.successor = next
    const opened = await this.connect(next, () => {
      if (this.listener === next) {
        this.lostListener(next)
        return
      }
      this.drop(next)
      // Given up at once, rather than by a timer that stopping the meeting cancels.
      if (this.listener === old && Number.isFinite(old.untilMs)) this.abandonHandover(old)
    })
    if (this.over || this.listener !== old) return
    if (!opened) {
      if (this.successor === next) this.successor = null
      this.after(Math.max(ROTATE_RETRY_MS, next.retryAfterMs), () => void this.rotate(old))
      return
    }
    const boundaryMs = old.timeline.endMs + OVERLAP_MS / 2
    next.fromMs = boundaryMs
    old.untilMs = boundaryMs
    this.after(OVERLAP_MS, () => {
      if (this.over || this.listener !== old) return
      if (this.successor !== next || !next.ready) {
        this.abandonHandover(old)
        this.after(ROTATE_RETRY_MS, () => void this.rotate(old))
        return
      }
      // A network that was slow may not have taken the old one as far as was agreed.
      old.untilMs = Math.min(boundaryMs, old.timeline.endMs)
      next.fromMs = old.untilMs
      for (const segment of old.deferred) {
        if (segment.index !== null && !segment.rest) old.handedOver.add(segment.index)
      }
      old.deferred = []
      old.deferredSpeakers.clear()
      this.listener = next
      this.successor = null
      this.retiring.add(old)
      void this.lastWords(old, 'end').then(() => this.drop(old))
      this.after(next.rotateAfterMs, () => void this.rotate(next))
    })
  }

  /**
   * Has a session settle what it has heard, and waits for that, though not for long: `flush` for
   * one that goes on, `end` for one about to be closed.
   */
  private lastWords(listener: Listener, settle: 'flush' | 'end'): Promise<void> {
    return new Promise((resolve) => {
      let quiet: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(timeout)
        clearTimeout(quiet)
        listener.onSettled = null
        resolve()
      }
      const timeout = setTimeout(done, LAST_WORDS_MS)
      listener.onSettled = () => {
        // A segment may have settled by itself just before the one that was asked for.
        clearTimeout(quiet)
        if (!listener.connection || !listener.ready) done()
        // Who said the last of it is told after it, and closing first would lose that.
        else if (listener.speakerOwed === null) quiet = setTimeout(done, LAST_WORDS_QUIET_MS)
      }
      if (settle === 'flush') listener.connection?.flush()
      else listener.connection?.end()
    })
  }

  private settle(listener: Listener, segment: SpeechSegment): void {
    const heardFromMs = listener.segmentStartMs
    listener.segmentStartMs = null
    listener.unsettled = null
    // A hand-over not yet decided: the session still speaks for the meeting, up to a boundary.
    if (this.listener === listener && Number.isFinite(listener.untilMs)) {
      const past = pastHandover(listener, segment)
      if (past) listener.deferred.push(past)
    }
    this.reportLine(listener, segment, heardFromMs)
  }

  /**
   * The words of a segment that are a session's to report and that no other session already
   * reported, each of those standing for one word here, nearest first, since two sessions time a
   * word a little differently; with what they matched.
   */
  private unreported(
    listener: Listener,
    words: SpokenWord[]
  ): { words: SpokenWord[]; matched: Reported[] } {
    const matched: Reported[] = []
    const kept = listener.own(words).filter(({ text, startMs, endMs, spoken }) => {
      if (!spoken) return true
      const middle = listener.middle(startMs, endMs)
      const said = normalized(text)
      let nearest: Reported | undefined
      for (const reported of this.reported) {
        if (!this.answersTo(listener, reported) || reported.word !== said) continue
        if (reported.matchedBy?.has(listener.id)) continue
        if (matched.includes(reported)) continue
        const gap = distance(middle, reported)
        if (gap < SAME_TIME_MS && (!nearest || gap < distance(middle, nearest))) nearest = reported
      }
      if (!nearest) return true
      matched.push(nearest)
      return false
    })
    return { words: kept, matched }
  }

  /** Whether another session already reported the turn a stretch of this one's sound lies in. */
  private turnReported(listener: Listener, startMs: number, endMs: number): boolean {
    const middle = listener.middle(startMs, endMs)
    return this.reported.some(
      (reported) => this.answersTo(listener, reported) && !reported.word && within(middle, reported)
    )
  }

  /**
   * Whether what another session reported lies in this one's part of the meeting, and so stands
   * for something this one heard; a session's neighbour across a hand-over says nothing for it.
   */
  private answersTo(listener: Listener, reported: Reported): boolean {
    const middle = (reported.fromMs + reported.untilMs) / 2
    return (
      reported.session !== listener.id && middle >= listener.fromMs && middle < listener.untilMs
    )
  }

  /**
   * Gives up a hand-over: the old session speaks for the meeting again, and reports what it set
   * aside, but for what the successor already reported.
   */
  private abandonHandover(old: Listener): void {
    if (!Number.isFinite(old.untilMs)) return
    old.untilMs = Number.POSITIVE_INFINITY
    for (const segment of old.deferred.splice(0)) {
      const speaker = segment.index === null ? undefined : old.deferredSpeakers.get(segment.index)
      const reported = this.reportLine(old, segment, null)
      if (reported && segment.index !== null && speaker) {
        this.emitSpeaker(old, segment.index, speaker, segment.rest)
      }
    }
    old.deferredSpeakers.clear()
  }

  /**
   * Reports what of a segment is this session's, as a line, unless another session already did;
   * whether it did.
   */
  private reportLine(listener: Listener, segment: SetAside, heardFromMs: number | null): boolean {
    const { timeline } = listener
    let { text } = segment
    let startMs = heardFromMs ?? timeline.endMs
    let { endMs } = timeline
    const words = segment.words?.some(({ spoken }) => spoken) ? segment.words : null
    let heard: Omit<Reported, 'session'>[] = []
    if (words) {
      const unreported = this.unreported(listener, words)
      const own = unreported.words
      // Each word already reported elsewhere answers for one word of this session's, reported now
      // or not; a session that hears the same sound again after this one is lost may match it too.
      for (const reported of unreported.matched) {
        reported.matchedBy ??= new Set()
        reported.matchedBy.add(listener.id)
      }
      if (own.length < words.length) text = textOf(own)
      const spoken = own.filter((word) => word.spoken)
      const last = spoken.at(-1)
      if (!last) return false
      startMs = timeline.toMeeting(spoken[0].startMs, 'start')
      endMs = timeline.toMeeting(last.endMs, 'end')
      heard = spoken.map((word) => ({
        fromMs: timeline.toMeeting(word.startMs, 'start'),
        untilMs: timeline.toMeeting(word.endMs, 'end'),
        word: normalized(word.text),
      }))
    } else if (segment.startMs !== undefined && segment.endMs !== undefined) {
      // A session that gives a turn's bounds but no words: the turn is all or nothing its own.
      if (!listener.owns(segment.startMs, segment.endMs)) return false
      if (this.turnReported(listener, segment.startMs, segment.endMs)) return false
      startMs = timeline.toMeeting(segment.startMs, 'start')
      endMs = timeline.toMeeting(segment.endMs, 'end')
      heard = [{ fromMs: startMs, untilMs: endMs }]
    }
    if (!text || this.isRepeat(listener, text, startMs)) return false
    endMs = Math.max(startMs, endMs)
    this.lastLine = { text: normalized(text), endMs, session: listener.id }
    if (this.listener === listener) {
      this.held = this.held.filter((chunk) => !chunk.sent || chunk.endMs > endMs)
    }
    // Sound still held may be heard again by another session, and a session retiring may yet
    // report what this one did.
    if (this.listener !== listener || this.retiring.size > 0) {
      this.reported.push(...heard.map((stretch) => ({ ...stretch, session: listener.id })))
    }
    // Nothing reported this long ago can still be heard again.
    this.reported = this.reported.filter((reported) => reported.untilMs > endMs - 2 * MAX_HELD_MS)
    this.made.lines += 1
    const { track } = this.deps
    this.deps.emit({
      type: 'line',
      line: {
        ...{ track, kind: 'speech', text },
        startMs: Math.round(startMs),
        endMs: Math.round(endMs),
        ...(segment.index === null ? {} : { ref: this.ref(listener, segment.index, segment.rest) }),
      },
    })
    return true
  }

  /** Whether two sessions heard the same thing, where one took over from the other. */
  private isRepeat(listener: Listener, text: string, startMs: number): boolean {
    const { lastLine } = this
    return (
      lastLine !== null &&
      lastLine.session !== listener.id &&
      lastLine.text === normalized(text) &&
      startMs < lastLine.endMs + SAME_TIME_MS
    )
  }
}
