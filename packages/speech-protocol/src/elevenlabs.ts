import { isRecordLike } from '@sim/utils/object'
import { createAnswerClock, mainSpeaker } from './answers'
import { pcmToBase64 } from './pcm'
import { openProviderSocket } from './socket'
import type {
  SpeakerStats,
  SpeechConnection,
  SpeechSegment,
  SpeechSession,
  SpeechSessionEvents,
  SpokenWord,
} from './types'

/** Letters of the languages that write full-width punctuation. */
const FULL_WIDTH_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const FULL_WIDTH_MARKS: Record<string, string> = {
  '，': ',',
  '。': '.',
  '？': '?',
  '！': '!',
  '：': ':',
  '；': ';',
}
const MARKS = Object.keys(FULL_WIDTH_MARKS).join('')
/** A full-width mark and the closing quotes or brackets right after it. */
const FULL_WIDTH_MARK = new RegExp(`([${MARKS}])([\\p{Pe}\\p{Pf}]*)`, 'gu')
const ENDS_IN_FULL_WIDTH_MARK = new RegExp(`([${MARKS}])[\\p{Pe}\\p{Pf}]*$`, 'u')
/**
 * Whether the text after a converted mark starts a new word, which a space goes before: a letter,
 * an opening bracket, or a digit after a sentence's end ("5。3" is two sentences, but "3：30" a
 * time and "1，000" a number). Quotes are left alone: "“" opens a quote in English but closes one
 * in German.
 */
function startsWord(mark: string, after: string): boolean {
  return /^[\p{L}\p{Ps}]/u.test(after) || (/[。？！]/u.test(mark) && /^\p{N}/u.test(after))
}

/**
 * Text with the punctuation its own language writes. Speech-to-text sometimes ends English with
 * Chinese marks ("blah, blah。"); in text with no Chinese, Japanese or Korean letters they become
 * the usual ones, followed by a space where a word comes next.
 */
function punctuated(text: string, inFullWidthScript: boolean): string {
  if (inFullWidthScript) return text
  return text.replace(
    FULL_WIDTH_MARK,
    (all: string, mark: string, closing: string, at: number) =>
      `${FULL_WIDTH_MARKS[mark]}${closing}${startsWord(mark, text.slice(at + all.length)) ? ' ' : ''}`
  )
}

function parseWords(value: unknown, inFullWidthScript: boolean): SpokenWord[] | null {
  if (!Array.isArray(value)) return null
  const words = value.filter(
    (word): word is Record<string, unknown> & { text: string; start: number; end: number } =>
      isRecordLike(word) &&
      typeof word.text === 'string' &&
      typeof word.start === 'number' &&
      typeof word.end === 'number'
  )
  return words.map((word, index) => {
    const next = words[index + 1]
    // A mark that became the usual one keeps a space before the word right after it.
    const endMark = inFullWidthScript ? undefined : ENDS_IN_FULL_WIDTH_MARK.exec(word.text)?.[1]
    const spaceAfter =
      endMark !== undefined &&
      next !== undefined &&
      next.type !== 'spacing' &&
      startsWord(endMark, next.text)
    return {
      text: `${punctuated(word.text, inFullWidthScript)}${spaceAfter ? ' ' : ''}`,
      startMs: word.start * 1_000,
      endMs: word.end * 1_000,
      spoken: word.type !== 'spacing',
    }
  })
}

/**
 * How long a settled segment of a diarized session waits for who spoke it, so it can be split where
 * the speaker changes. It usually comes at once; one that does not is reported whole without it.
 */
const DIARIZATION_WAIT_MS = 1_500
/**
 * A stretch of one speaker shorter than both of these is taken for the diarizer flapping, and kept
 * with its neighbour rather than made a line of its own.
 */
const MIN_RUN_WORDS = 2
const MIN_RUN_MS = 600

/** A spoken word as a `diarized_transcript` gives it: times may be missing, speaker unresolved. */
interface DiarizedWord {
  startMs: number | null
  endMs: number | null
  speaker: string | null
}

function parseDiarizedWords(value: unknown): DiarizedWord[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((word) =>
    isRecordLike(word) && word.type !== 'spacing'
      ? [
          {
            startMs: typeof word.start === 'number' ? word.start * 1_000 : null,
            endMs: typeof word.end === 'number' ? word.end * 1_000 : null,
            speaker: typeof word.speaker_id === 'string' ? word.speaker_id : null,
          },
        ]
      : []
  )
}

/** Who said most of it; null when nobody was recognized. */
function speakerOf(diarized: DiarizedWord[]): string | null {
  return mainSpeaker(diarized.flatMap(({ speaker }) => speaker ?? []))
}

/**
 * Who said each spoken word: the diarized word in the same place when both list as many, which is
 * the provider's own words; otherwise the one nearest it in time.
 */
function speakersOfWords(spoken: SpokenWord[], diarized: DiarizedWord[]): (string | null)[] {
  if (spoken.length === diarized.length) return diarized.map(({ speaker }) => speaker)
  const timed = diarized.filter(
    (word): word is DiarizedWord & { startMs: number; endMs: number } =>
      word.startMs !== null && word.endMs !== null
  )
  return spoken.map(({ startMs, endMs }) => {
    const middle = (startMs + endMs) / 2
    let nearest: { speaker: string | null; distance: number } | null = null
    for (const word of timed) {
      const distance = Math.max(word.startMs - middle, middle - word.endMs, 0)
      if (!nearest || distance < nearest.distance) nearest = { speaker: word.speaker, distance }
    }
    return nearest?.speaker ?? null
  })
}

interface Run {
  speaker: string | null
  /** Spoken words, by their place among the segment's spoken words. */
  from: number
  until: number
}

/**
 * A segment's spoken words in stretches of one speaker each. A word nobody was recognized in goes
 * with the speaker before it, and a stretch too short to trust joins the neighbour nearer in time.
 */
function speakerRuns(spoken: SpokenWord[], speakers: (string | null)[]): Run[] {
  const resolved = [...speakers]
  for (let i = 1; i < resolved.length; i++) resolved[i] ??= resolved[i - 1]
  for (let i = resolved.length - 2; i >= 0; i--) resolved[i] ??= resolved[i + 1]
  const runs: Run[] = []
  resolved.forEach((speaker, i) => {
    const last = runs.at(-1)
    if (last && last.speaker === speaker) last.until = i + 1
    else runs.push({ speaker, from: i, until: i + 1 })
  })
  const tiny = ({ from, until }: Run) =>
    until - from < MIN_RUN_WORDS && spoken[until - 1].endMs - spoken[from].startMs < MIN_RUN_MS
  for (let i = runs.findIndex(tiny); runs.length > 1 && i !== -1; i = runs.findIndex(tiny)) {
    const run = runs[i]
    const before = runs[i - 1]
    const after = runs[i + 1]
    const gapBefore = before
      ? spoken[run.from].startMs - spoken[before.until - 1].endMs
      : Number.POSITIVE_INFINITY
    const gapAfter = after
      ? spoken[after.from].startMs - spoken[run.until - 1].endMs
      : Number.POSITIVE_INFINITY
    if (before && gapBefore <= gapAfter) before.until = run.until
    else if (after) after.from = run.from
    runs.splice(i, 1)
    // Taken in, it may leave two stretches of one speaker side by side.
    for (let j = runs.length - 1; j > 0; j--) {
      if (runs[j].speaker !== runs[j - 1].speaker) continue
      runs[j - 1].until = runs[j].until
      runs.splice(j, 1)
    }
  }
  return runs
}

const textOf = (words: SpokenWord[]) =>
  words
    .map(({ text }) => text)
    .join('')
    .trim()

/**
 * A segment as lines, one for each stretch of one speaker, each with who spoke it. Unsplit, it
 * keeps its own text and is spoken by whoever said most of it.
 */
function splitBySpeaker(
  segment: SpeechSegment,
  diarized: DiarizedWord[]
): { segment: SpeechSegment; speaker: string | null }[] {
  const whole = [{ segment, speaker: speakerOf(diarized) }]
  const words = segment.words ?? []
  const spoken = words.filter((word) => word.spoken)
  if (spoken.length < 2) return whole
  const runs = speakerRuns(spoken, speakersOfWords(spoken, diarized))
  if (runs.length < 2) return whole
  // The spacing and punctuation after a spoken word stay with it.
  const starts = runs.map(({ from }) => words.indexOf(spoken[from]))
  starts[0] = 0
  return runs.map(({ speaker }, i) => {
    const part = words.slice(starts[i], starts[i + 1] ?? words.length)
    return { segment: { ...segment, text: textOf(part), words: part }, speaker }
  })
}

/** The names a `speaker_names` message gives, by speaker id; null when it gives none. */
function parseSpeakerNames(value: unknown): Map<string, string> | null {
  if (!isRecordLike(value)) return null
  const names = new Map<string, string>()
  for (const [speaker, name] of Object.entries(value)) {
    if (typeof name === 'string' && name.trim()) names.set(speaker, name.trim())
  }
  return names.size > 0 ? names : null
}

/** A settled segment of a diarized session, waiting for who spoke it. */
interface Waiting {
  /** With the provider's index for it. */
  segment: SpeechSegment & { index: number }
  /** Waited as long as it should, and is reported without who spoke it. */
  overdue: boolean
  timer: ReturnType<typeof setTimeout>
}

const sameTerms = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((term, i) => term === b[i])

/**
 * One connection to ElevenLabs' realtime speech-to-text. What it should send back was settled by
 * Sim in the URL; this reads those choices from there.
 */
export function connectElevenLabs(
  session: SpeechSession,
  events: SpeechSessionEvents
): SpeechConnection {
  const choices = new URL(session.url).searchParams
  const timed = choices.get('include_timestamps') === 'true'
  const diarized = choices.get('diarize') === 'true'
  /** The key terms it listens for now: those it opened with, until others are sent. */
  let keyterms = choices.getAll('keyterms')
  /** Settled, but with its times still to come. */
  let untimed: SpeechSegment | null = null
  /**
   * Settled segments, in order, each waiting for who spoke it, by the provider's index for it. A
   * `diarized_transcript` may come before the segment's times or after, but it usually comes.
   */
  const waiting: Waiting[] = []
  /** Who spoke each word of a segment not yet reported, by the provider's index for it. */
  const diarization = new Map<number, DiarizedWord[]>()
  /** Segments reported before who spoke them came: the provider's index to the line's. */
  const unattributed = new Map<number, number>()
  /** The provider's index of the last segment reported. */
  let lastSettled = -1
  /** The index of the next line: one segment split where the speaker changes is several. */
  let nextIndex = 0
  /**
   * Told to settle everything before it closes. Its owner waits only so long for the last lines,
   * so they are reported as they settle, and told who spoke them after.
   */
  let ending = false
  const speakerStats: SpeakerStats = {
    segments: 0,
    told: 0,
    unrecognized: 0,
    early: 0,
    split: 0,
    late: 0,
  }

  function settle(segment: SpeechSegment | null): void {
    untimed = null
    if (!segment) return
    const { index } = segment
    if (index === null) {
      events.onSegment(segment)
      return
    }
    const entry: Waiting = {
      segment: { ...segment, index },
      overdue: false,
      timer: setTimeout(() => {
        entry.overdue = true
        report()
      }, DIARIZATION_WAIT_MS),
    }
    waiting.push(entry)
    report(ending)
  }

  /**
   * Reports the segments that waited long enough, in order: as lines split by who spoke them once
   * that is known, whole otherwise; all of them, now, when the session is ending.
   */
  function report(all = false): void {
    for (let entry = waiting[0]; entry; entry = waiting[0]) {
      const { segment } = entry
      const words = diarization.get(segment.index)
      if (!words && !entry.overdue && !all) return
      waiting.shift()
      clearTimeout(entry.timer)
      diarization.delete(segment.index)
      lastSettled = Math.max(lastSettled, segment.index)
      if (!words) {
        speakerStats.late += 1
        speakerStats.segments += 1
        unattributed.set(segment.index, nextIndex)
        events.onSegment({ ...segment, index: nextIndex++ })
        continue
      }
      const parts = splitBySpeaker(segment, words)
      if (parts.length > 1) speakerStats.split += 1
      for (const part of parts) {
        const index = nextIndex++
        speakerStats.segments += 1
        events.onSegment({ ...part.segment, index })
        events.onSpeaker?.(index, part.speaker)
      }
    }
  }

  function receive(message: Record<string, unknown>): void {
    const heard = typeof message.text === 'string' ? message.text.trim() : ''
    const inFullWidthScript = FULL_WIDTH_SCRIPT.test(heard)
    const text = punctuated(heard, inFullWidthScript)
    const index =
      diarized && Number.isInteger(message.segment_index) ? Number(message.segment_index) : null
    switch (message.message_type) {
      case 'session_started':
        events.onReady()
        break
      case 'partial_transcript':
        if (text) events.onPartial(text)
        break
      case 'committed_transcript':
        settle(untimed)
        if (timed) untimed = { text, words: null, index }
        else settle({ text, words: null, index })
        break
      case 'committed_transcript_with_timestamps':
        // Without `include_timestamps` it still comes for language detection, after its double.
        if (timed) {
          settle({
            text,
            words: parseWords(message.words, inFullWidthScript),
            index: untimed?.index ?? index,
          })
        }
        break
      case 'diarized_transcript': {
        if (index === null) break
        const words = parseDiarizedWords(message.words)
        speakerStats.told += 1
        if (speakerOf(words) === null) speakerStats.unrecognized += 1
        const reportedAs = unattributed.get(index)
        if (reportedAs !== undefined) {
          unattributed.delete(index)
          events.onSpeaker?.(reportedAs, speakerOf(words))
          break
        }
        // One for a segment reported already, with its speaker, says nothing new.
        if (index <= lastSettled) break
        if (!waiting.some(({ segment }) => segment.index === index)) speakerStats.early += 1
        diarization.set(index, words)
        report()
        break
      }
      case 'speakers_merged': {
        const { from_speaker_id: from, to_speaker_id: to } = message
        if (typeof from !== 'string' || typeof to !== 'string') break
        // Told after the merge, a speaker held back would be taken for someone new.
        for (const words of diarization.values()) {
          for (const word of words) if (word.speaker === from) word.speaker = to
        }
        events.onSpeakersMerged?.(from, to)
        break
      }
      case 'speaker_names': {
        const names = parseSpeakerNames(message.speaker_names)
        if (names) events.onSpeakerNames?.(names)
        break
      }
      case 'keyterms_update_rejected':
        if (typeof message.reason === 'string') events.onKeytermsRejected?.(message.reason)
        break
    }
  }

  /** It answers all sound it is sent, even silence, so one that does not has gone away. */
  const clock = createAnswerClock(
    () => connection.socket.bufferedAmount,
    choices.has('keepalive_interval_ms') ? 'all' : 'none'
  )
  // An error message is always followed by the close that this acts on.
  const connection = openProviderSocket(session, events, {
    onMessage(message) {
      clock.answered()
      if (!(message instanceof ArrayBuffer)) receive(message)
    },
    beforeFail: () => {
      settle(untimed)
      report(true)
    },
  })
  const { socket } = connection

  function send(samples: Int16Array, commit: boolean): void {
    if (!connection.open) return
    socket.send(
      JSON.stringify({
        message_type: 'input_audio_chunk',
        audio_base_64: pcmToBase64(samples),
        sample_rate: session.sampleRate,
        commit,
      })
    )
  }

  const commit = () => send(new Int16Array(0), true)
  return {
    get backlog() {
      return socket.bufferedAmount
    },
    get unansweredMs() {
      return clock.unansweredMs
    },
    ...(diarized ? { speakerStats } : {}),
    sendAudio(samples) {
      clock.sent(samples)
      send(samples, false)
    },
    flush: commit,
    end() {
      ending = true
      commit()
      report(true)
    },
    updateKeyterms(terms) {
      if (!connection.open || sameTerms(terms, keyterms)) return
      keyterms = [...terms]
      socket.send(JSON.stringify({ message_type: 'update_keyterms', keyterms }))
    },
    close() {
      if (connection.closed) return
      // A line waiting for its times, or for who spoke it, is no less settled for them not coming.
      settle(untimed)
      report(true)
      connection.close()
    },
  }
}
