import { compareStrings } from '@sim/utils/string'
import { MEETING_SEGMENT_TEXT_MAX_LENGTH, MEETING_SPEAKERS_MAX } from '@/lib/meetings/constants'
import type { BatchWord } from '@/lib/speech/batch/elevenlabs'

type Track = 'me' | 'others'

/** Where a stretch of a track's audio file falls in the meeting. Stretches are in file order. */
export interface TimelineSpan {
  fileMs: number
  meetingMs: number
}

/** A line as the second transcription heard it, in meeting time. `voice` is the provider's ID. */
export interface HeardLine {
  track: Track
  text: string
  startMs: number
  endMs: number
  voice: string | null
  /** Whether a space comes before it, should it join the line before. */
  spaced: boolean
}

/** A line of a capture as it will be stored, before it is numbered. */
export interface CaptureLine {
  kind: 'speech' | 'gap'
  track: Track
  speakerLabel: string | null
  text: string
  startMs: number
  endMs: number
}

/** A pause this long ends a piece of speech, which voices are told apart by and lines joined from. */
const PIECE_PAUSE_MS = 500
/** A line goes on across a shorter pause than this... */
const LINE_PAUSE_MS = 2_500
/** ...unless it ended a sentence and the pause lasted this long... */
const SENTENCE_PAUSE_MS = 1_000
/** ...or it would run longer than this. */
const LINE_MAX_MS = 30_000
/** A sentence's last mark in any script, then closing quotes or brackets. Unicode omits "…". */
const SENTENCE_END = /[\p{Sentence_Terminal}…]["'\p{Pe}\p{Pf}]*$/u
/** A voice and a live label must share at least this much speech to be taken for each other... */
const MIN_SHARED_MS = 500
/** ...and at least this share of the voice's speech. */
const MIN_SHARED_FRACTION = 0.2
/** A voice the provider split off another keeps that one's label when this much of it lies there. */
const SPLIT_FRACTION = 0.5
/** Lines are compared within windows this long, so a long meeting is not compared line by line. */
const OVERLAP_WINDOW_MS = 10_000

/** The stretch a file time falls in: the last one starting at or before it, or before it for an end. */
function spanAt(timeline: readonly TimelineSpan[], fileMs: number, edge: 'start' | 'end'): number {
  let low = 0
  let high = timeline.length - 1
  let found = 0
  while (low <= high) {
    const middle = (low + high) >> 1
    const reached =
      edge === 'start' ? timeline[middle].fileMs <= fileMs : timeline[middle].fileMs < fileMs
    if (reached) {
      found = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found
}

/**
 * The meeting time of a time in the file. `edge` settles a time where two stretches meet: the end
 * of one, or the start of the next. Without a timeline, file time is meeting time.
 */
export function toMeetingTime(
  timeline: readonly TimelineSpan[],
  fileMs: number,
  edge: 'start' | 'end'
): number {
  if (timeline.length === 0) return Math.round(fileMs)
  const span = timeline[spanAt(timeline, fileMs, edge)]
  return Math.round(span.meetingMs + Math.max(fileMs - span.fileMs, 0))
}

/**
 * Pieces of speech of one track from the words the provider timed: a piece ends where the voice
 * changes, at a short pause, where the audio was cut, or before it grows longer or larger than a
 * line may be.
 */
export function buildLines(
  words: readonly BatchWord[],
  track: Track,
  timeline: readonly TimelineSpan[]
): HeardLine[] {
  const lines: HeardLine[] = []
  let current: { line: HeardLine; span: number; fileEndMs: number } | null = null
  for (const word of words) {
    const fileStartMs = word.start * 1_000
    const fileEndMs = word.end * 1_000
    const span = spanAt(timeline, fileStartMs, 'start')
    const voice = track === 'others' ? word.speakerId : null
    const startMs = toMeetingTime(timeline, fileStartMs, 'start')
    const endMs = Math.max(startMs, toMeetingTime(timeline, fileEndMs, 'end'))
    if (
      current &&
      current.line.voice === voice &&
      current.span === span &&
      fileStartMs - current.fileEndMs < PIECE_PAUSE_MS &&
      endMs - current.line.startMs <= LINE_MAX_MS &&
      current.line.text.length + 1 + word.text.length <= MEETING_SEGMENT_TEXT_MAX_LENGTH
    ) {
      current.line.text += word.spaced ? ` ${word.text}` : word.text
      current.line.endMs = Math.max(current.line.endMs, endMs)
      current.fileEndMs = fileEndMs
      continue
    }
    const line: HeardLine = {
      track,
      text: word.text.slice(0, MEETING_SEGMENT_TEXT_MAX_LENGTH),
      startMs,
      endMs,
      voice,
      spaced: word.spaced,
    }
    lines.push(line)
    current = { line, span, fileEndMs }
  }
  return lines
}

/**
 * Joins a track's pieces of speech into lines as people say them: a line goes on across a pause
 * until it ends a sentence, the pause grows long, the line would pass half a minute, or someone on
 * the other track speaks during the pause, so a line stays one person's turn and the transcript
 * still reads in the order it was said.
 */
export function joinPieces(
  pieces: readonly HeardLine[],
  otherTrack: readonly { startMs: number; endMs: number }[]
): HeardLine[] {
  const others = [...otherTrack].sort((a, b) => a.startMs - b.startMs)
  // The latest end of the other track's speech among those starting up to each one.
  const reach: number[] = []
  for (const { endMs } of others) reach.push(Math.max(reach.at(-1) ?? 0, endMs))
  const othersSpeakBetween = (fromMs: number, toMs: number): boolean => {
    let low = 0
    let high = others.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (others[middle].startMs < toMs) low = middle + 1
      else high = middle
    }
    return low > 0 && reach[low - 1] > fromMs
  }

  const lines: HeardLine[] = []
  for (const piece of pieces) {
    const line = lines.at(-1)
    if (!line) {
      lines.push(piece)
      continue
    }
    const pause = piece.startMs - line.endMs
    const text = `${line.text}${piece.spaced ? ' ' : ''}${piece.text}`
    const endMs = Math.max(line.endMs, piece.endMs)
    if (
      line.voice === piece.voice &&
      // A voice the provider could not tell apart is nobody in particular on the others' track.
      (piece.track === 'me' || piece.voice !== null) &&
      pause < LINE_PAUSE_MS &&
      !(pause >= SENTENCE_PAUSE_MS && SENTENCE_END.test(line.text)) &&
      endMs - line.startMs <= LINE_MAX_MS &&
      text.length <= MEETING_SEGMENT_TEXT_MAX_LENGTH &&
      !(pause > 0 && othersSpeakBetween(line.endMs, piece.startMs))
    ) {
      lines[lines.length - 1] = { ...line, text, endMs }
    } else {
      lines.push(piece)
    }
  }
  return lines
}

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

/** The words of these lines, in any language, those written without spaces included. */
export function countWords(lines: readonly { text: string }[]): number {
  let words = 0
  for (const { text } of lines) {
    for (const { isWordLike } of wordSegmenter.segment(text)) if (isWordLike) words += 1
  }
  return words
}

/**
 * Whether a track's second transcription heard far less than the live one did, which means
 * something went wrong with its audio rather than that the live one made words up.
 */
export function isClearlyWorse(heardWords: number, liveWords: number): boolean {
  return (liveWords > 0 && heardWords === 0) || (liveWords >= 50 && heardWords < 0.6 * liveWords)
}

/**
 * The lines that fall within the capture, and how many words fell outside it, which a timeline
 * that does not match the meeting would put there.
 */
export function withinCapture(
  lines: readonly HeardLine[],
  { startMs, endMs }: { startMs: number; endMs: number }
): { kept: HeardLine[]; outsideWords: number } {
  const kept: HeardLine[] = []
  let outsideWords = 0
  for (const line of lines) {
    if (line.startMs >= startMs && line.endMs <= endMs) kept.push(line)
    else outsideWords += countWords([line])
  }
  return { kept, outsideWords }
}

interface Timed {
  startMs: number
  endMs: number
}

function shared(a: Timed, b: Timed): number {
  return Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs))
}

function windowsOf({ startMs, endMs }: Timed): number[] {
  const first = Math.floor(startMs / OVERLAP_WINDOW_MS)
  const last = Math.floor(endMs / OVERLAP_WINDOW_MS)
  return Array.from({ length: last - first + 1 }, (_, index) => first + index)
}

/**
 * The label each voice the second transcription heard takes, by how much it spoke where the live
 * transcript had a label. Voices and labels are paired one to one, most shared speech first, so a
 * voice its owner named keeps its name. A voice the provider split off another keeps that one's
 * label; any other gets a label no line of the meeting has, after `highestLabel`, while there are
 * labels left. A voice that gets none is left out.
 */
export function labelVoices(
  heard: readonly HeardLine[],
  live: readonly (Timed & { speakerLabel: string | null })[],
  highestLabel: number
): Map<string, string> {
  const talk = new Map<string, number>()
  for (const line of heard) {
    if (line.voice === null) continue
    talk.set(line.voice, (talk.get(line.voice) ?? 0) + line.endMs - line.startMs)
  }
  const byWindow = new Map<number, (Timed & { speakerLabel: string })[]>()
  for (const line of live) {
    const { speakerLabel } = line
    if (speakerLabel === null) continue
    // One object in every window it crosses, so a line met twice is counted once.
    const labeled = { startMs: line.startMs, endMs: line.endMs, speakerLabel }
    for (const window of windowsOf(line)) {
      const lines = byWindow.get(window) ?? []
      lines.push(labeled)
      byWindow.set(window, lines)
    }
  }
  const overlaps = new Map<string, Map<string, number>>()
  for (const line of heard) {
    if (line.voice === null) continue
    const seen = new Set<Timed>()
    const ofVoice = overlaps.get(line.voice) ?? new Map<string, number>()
    overlaps.set(line.voice, ofVoice)
    for (const window of windowsOf(line)) {
      for (const other of byWindow.get(window) ?? []) {
        if (seen.has(other)) continue
        seen.add(other)
        const ms = shared(line, other)
        if (ms > 0) ofVoice.set(other.speakerLabel, (ofVoice.get(other.speakerLabel) ?? 0) + ms)
      }
    }
  }

  const pairs = [...overlaps].flatMap(([voice, labels]) =>
    [...labels].map(([label, ms]) => ({ voice, label, ms }))
  )
  pairs.sort(
    (a, b) => b.ms - a.ms || compareStrings(a.voice, b.voice) || compareStrings(a.label, b.label)
  )
  const labels = new Map<string, string>()
  const taken = new Set<string>()
  for (const { voice, label, ms } of pairs) {
    if (labels.has(voice) || taken.has(label)) continue
    if (ms < Math.max(MIN_SHARED_MS, MIN_SHARED_FRACTION * (talk.get(voice) ?? 0))) continue
    labels.set(voice, label)
    taken.add(label)
  }

  let next = highestLabel
  const rest = [...talk]
    .filter(([voice]) => !labels.has(voice))
    .sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))
  for (const [voice, ms] of rest) {
    const best = pairs.find((pair) => pair.voice === voice)
    if (best && best.ms >= SPLIT_FRACTION * ms) {
      labels.set(voice, best.label)
    } else if (next < MEETING_SPEAKERS_MAX) {
      next += 1
      labels.set(voice, `Speaker ${next}`)
    }
  }
  return labels
}

/** A capture's lines in the order they were said; the owner first where two start together. */
export function inSpokenOrder(lines: readonly CaptureLine[]): CaptureLine[] {
  return [...lines].sort(
    (a, b) =>
      a.startMs - b.startMs ||
      (a.track === b.track ? 0 : a.track === 'me' ? -1 : 1) ||
      a.endMs - b.endMs
  )
}
