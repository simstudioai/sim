import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { AudioTimeline } from '@/renderer/recorder/audio-timeline'
import type {
  SpeechConnection,
  SpeechSegment,
  SpeechSessionEvents,
  SpokenWord,
} from '@/renderer/recorder/speech-session'
import {
  type CaptureEvent,
  MEETING_SAMPLE_RATE,
  type SpeechSession,
} from '@/shared/meeting-capture'

const MINUTE_MS = 60_000
/** Sound is held, in memory only, for at most this long; what does not fit becomes a gap. */
const MAX_HELD_MS = 30_000
const CONNECT_TIMEOUT_MS = 10_000
const RETRY_MS = 1_000
const MAX_RETRY_MS = 10_000
/** How much of a session's allowed length is used, leaving time to fail at replacing it. */
const ROTATE_AFTER_SHARE = 0.75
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
  sent: boolean
}

interface SpeechTrackDeps {
  track: DesktopMeetingTrack
  openSession(track: DesktopMeetingTrack): Promise<SpeechSession | null>
  connect(url: string, events: SpeechSessionEvents): SpeechConnection
  emit(event: CaptureEvent): void
}

/** A session, with the part of the meeting that is its own to transcribe. */
class Listener {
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

  constructor(readonly number: number) {}

  send(chunk: HeldChunk): void {
    this.timeline.add(chunk.startMs, chunk.endMs - chunk.startMs)
    this.connection?.sendAudio(chunk.samples)
  }

  /** The words of a segment that are this session's to report. */
  own(words: SpokenWord[]): SpokenWord[] {
    return words.filter(({ startMs, endMs }) => {
      const middle = this.timeline.toMeeting((startMs + endMs) / 2, 'start')
      return middle >= this.fromMs && middle < this.untilMs
    })
  }
}

const normalized = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

let sessionsOpened = 0

/**
 * Turns one track's sound into lines. It keeps a speech-to-text session open, replaces it when it
 * drops or grows old, and repeats to the new one whatever the old one had not settled.
 */
export class SpeechTrack {
  private held: HeldChunk[] = []
  /** Sound that was let go before any session heard it. */
  private lost: { startMs: number; endMs: number } | null = null
  private listener: Listener | null = null
  /** The session about to replace `listener`. */
  private successor: Listener | null = null
  private readonly retiring = new Set<Listener>()
  private lastLine: { text: string; endMs: number; session: number } | null = null
  private failures = 0
  private over = false
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(private readonly deps: SpeechTrackDeps) {
    void this.reconnect()
  }

  /** Takes the next sound heard. */
  push(samples: Int16Array, startMs: number): void {
    if (this.over) return
    const endMs = startMs + (samples.length / MEETING_SAMPLE_RATE) * 1_000
    const chunk: HeldChunk = { startMs, endMs, samples, sent: false }
    this.held.push(chunk)
    if (this.listener?.ready) {
      chunk.sent = true
      this.listener.send(chunk)
      if (this.successor?.ready) this.successor.send(chunk)
    }
    while (this.held.length > 0 && endMs - this.held[0].startMs > MAX_HELD_MS) {
      const dropped = this.held.shift()
      if (dropped && !dropped.sent) this.lose(dropped)
    }
  }

  /** Settles what is being said right now, if anything is. */
  async flush(): Promise<void> {
    const { listener } = this
    if (listener?.ready && listener.segmentStartMs !== null) await this.lastWords(listener)
  }

  /** Ends the track once its last words are in. */
  async finish(): Promise<void> {
    if (this.over) return
    this.over = true
    const { listener } = this
    if (listener?.ready) await this.lastWords(listener)
    for (const chunk of this.held) {
      if (!chunk.sent) this.lose(chunk)
    }
    this.reportLoss()
    this.close()
  }

  /** Ends the track now. */
  abort(): void {
    this.over = true
    this.close()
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
    listener.connection?.close()
    listener.connection = null
    listener.onSettled?.()
    this.retiring.delete(listener)
    if (this.listener === listener) this.listener = null
    if (this.successor === listener) this.successor = null
  }

  private after(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      run()
    }, ms)
    this.timers.add(timer)
  }

  private lose({ startMs, endMs }: HeldChunk): void {
    this.lost = { startMs: this.lost?.startMs ?? startMs, endMs }
  }

  private reportLoss(): void {
    if (!this.lost) return
    const { startMs, endMs } = this.lost
    this.lost = null
    const { track } = this.deps
    this.deps.emit({ type: 'line', line: { track, kind: 'gap', text: '', startMs, endMs } })
  }

  private async reconnect(): Promise<void> {
    const listener = new Listener(++sessionsOpened)
    this.listener = listener
    if (await this.connect(listener, () => this.lostListener(listener))) {
      this.failures = 0
      this.deps.emit({ type: 'track', track: this.deps.track, status: 'live' })
      this.reportLoss()
      for (const chunk of this.held) {
        chunk.sent = true
        listener.send(chunk)
      }
      this.after(listener.rotateAfterMs, () => void this.rotate(listener))
    } else {
      this.lostListener(listener)
    }
  }

  private lostListener(listener: Listener): void {
    if (this.over || this.listener !== listener) return
    this.drop(listener)
    // One begun to replace it has not heard what it missed, so a new one is told instead.
    if (this.successor) this.drop(this.successor)
    this.deps.emit({ type: 'track', track: this.deps.track, status: 'reconnecting' })
    // None of what is held was settled, so the next session hears it all.
    for (const chunk of this.held) chunk.sent = false
    const delayMs = Math.min(RETRY_MS * 2 ** this.failures, MAX_RETRY_MS)
    this.failures += 1
    this.after(delayMs, () => void this.reconnect())
  }

  /** Opens a session for a listener; false when none could be had. */
  private async connect(listener: Listener, onClosed: () => void): Promise<boolean> {
    const session = await this.deps.openSession(this.deps.track).catch(() => null)
    if (!session || this.over) return false
    listener.rotateAfterMs = session.maxDurationMs * ROTATE_AFTER_SHARE
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        listener.connection?.close()
        resolve(false)
      }, CONNECT_TIMEOUT_MS)
      const connection = this.deps.connect(session.url, {
        onReady: () => {
          clearTimeout(timeout)
          // Ended, or given up on, while connecting.
          if (this.over || (this.listener !== listener && this.successor !== listener)) {
            connection.close()
            resolve(false)
            return
          }
          listener.ready = true
          resolve(true)
        },
        onClosed: () => {
          clearTimeout(timeout)
          if (!listener.ready) {
            resolve(false)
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
          this.settle(listener, segment)
          listener.onSettled?.()
        },
        onSpeaker: (index, speakerLabel) =>
          this.deps.emit({ type: 'speaker', ref: this.ref(listener, index), speakerLabel }),
      })
      listener.connection = connection
    })
  }

  private ref(listener: Listener, index: number): string {
    return `${this.deps.track}:${listener.number}:${index}`
  }

  /** Hands over to a new session, both listening for a moment so that no word is cut in two. */
  private async rotate(old: Listener): Promise<void> {
    if (this.over || this.listener !== old || !old.ready) return
    const next = new Listener(++sessionsOpened)
    this.successor = next
    const opened = await this.connect(next, () => {
      if (this.listener === next) this.lostListener(next)
      else this.drop(next)
    })
    if (this.over || this.listener !== old) return
    if (!opened) {
      if (this.successor === next) this.successor = null
      this.after(ROTATE_RETRY_MS, () => void this.rotate(old))
      return
    }
    const boundaryMs = old.timeline.endMs + OVERLAP_MS / 2
    next.fromMs = boundaryMs
    old.untilMs = boundaryMs
    this.after(OVERLAP_MS, () => {
      if (this.over || this.listener !== old) return
      if (this.successor !== next || !next.ready) {
        old.untilMs = Number.POSITIVE_INFINITY
        this.after(ROTATE_RETRY_MS, () => void this.rotate(old))
        return
      }
      this.listener = next
      this.successor = null
      this.retiring.add(old)
      void this.lastWords(old).then(() => this.drop(old))
      this.after(next.rotateAfterMs, () => void this.rotate(next))
    })
  }

  /** Has a session settle what it has heard, and waits for that, though not for long. */
  private lastWords(listener: Listener): Promise<void> {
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
        if (listener.connection && listener.ready) quiet = setTimeout(done, LAST_WORDS_QUIET_MS)
        else done()
      }
      listener.connection?.commit()
    })
  }

  private settle(listener: Listener, segment: SpeechSegment): void {
    const heardFromMs = listener.segmentStartMs
    listener.segmentStartMs = null
    const { timeline } = listener
    let { text } = segment
    let startMs = heardFromMs ?? timeline.endMs
    let { endMs } = timeline
    const words = segment.words?.some(({ spoken }) => spoken) ? segment.words : null
    if (words) {
      const own = listener.own(words)
      if (own.length < words.length) {
        text = own
          .map((word) => word.text)
          .join('')
          .trim()
      }
      const spoken = own.filter((word) => word.spoken)
      const last = spoken.at(-1)
      if (!last) return
      startMs = timeline.toMeeting(spoken[0].startMs, 'start')
      endMs = timeline.toMeeting(last.endMs, 'end')
    }
    if (!text || this.isRepeat(listener, text, startMs)) return
    endMs = Math.max(startMs, endMs)
    this.lastLine = { text: normalized(text), endMs, session: listener.number }
    this.held = this.held.filter((chunk) => !chunk.sent || chunk.endMs > endMs)
    const { track } = this.deps
    this.deps.emit({
      type: 'line',
      line: {
        ...{ track, kind: 'speech', text },
        startMs: Math.round(startMs),
        endMs: Math.round(endMs),
        ...(segment.index === null ? {} : { ref: this.ref(listener, segment.index) }),
      },
    })
  }

  /** Whether two sessions heard the same thing, where one took over from the other. */
  private isRepeat(listener: Listener, text: string, startMs: number): boolean {
    const { lastLine } = this
    return (
      lastLine !== null &&
      lastLine.session !== listener.number &&
      lastLine.text === normalized(text) &&
      startMs < lastLine.endMs + SAME_TIME_MS
    )
  }
}
