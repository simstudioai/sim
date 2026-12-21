import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createLogger } from '@sim/logger'
import {
  connectSpeech,
  type SpeakerStats,
  SPEECH_INPUT_SAMPLE_RATE,
  type SpeechSegment,
  type SpeechSession,
  type SpeechSessionEvents,
} from '@sim/speech-protocol'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { MEETING_SPEECH_SESSION_MAX_MS } from '@/lib/meetings/constants'
import { buildLines } from '@/lib/meetings/refine/lines'
import { nameVoices, type SpeakerTurn } from '@/lib/meetings/voice-names'
import { buildBatchRequest, transcribeBatch } from '@/lib/speech/batch/elevenlabs'
import { elevenLabsSpeechAdapter } from '@/lib/speech/realtime/providers/elevenlabs'

/**
 * Measures meeting transcription quality through the real pieces: the server's ElevenLabs session
 * builder opens each session exactly as it does for a meeting's `others` track, and the shared
 * speech protocol streams recorded meetings at real-time pace and reports what came back. Each
 * transcript is scored against the AMI Meeting Corpus' manual reference: word error rate, how many
 * lines end with a speaker, whether speakers match the real people, speaker names, how many segments
 * were split where the speaker changed, and the order speakers and lines arrive in. It calls ElevenLabs (about $0.27 an hour of audio) and needs no
 * database or running app; the desktop's track splitting and session hand-over are not exercised.
 *
 * The `batch` configurations send the same audio through the server's batch request builder and
 * its line builder instead, as a meeting is transcribed again after Stop, so the two can be
 * compared on the same meetings. The `opus` ones encode it first as the desktop does (needs
 * `ffmpeg`), to measure what the codec costs.
 *
 * Fetch the audio with `scripts/meetings-eval/fetch_ami.py` (see its README), then from apps/sim:
 *
 *   MEETINGS_EVAL_DATA=/data/ami MEETINGS_EVAL_REPORT_PATH=/tmp/eval/report.json \
 *   MEETINGS_EVAL_CONFIG=baseline,no-names bun --no-env-file scripts/test-meetings-transcription-e2e.ts
 *
 * The JSON report goes to `MEETINGS_EVAL_REPORT_PATH`, with a markdown summary beside it.
 */
const logger = createLogger('MeetingsTranscriptionE2E')

function required(name: string): string {
  const value = process.env[name]?.trim()
  assert(value, `${name} must be explicitly provided`)
  return value
}

required('ELEVENLABS_API_KEY')
const dataDir = required('MEETINGS_EVAL_DATA')
const reportPath = required('MEETINGS_EVAL_REPORT_PATH')
const configNames = (process.env.MEETINGS_EVAL_CONFIG ?? 'baseline')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean)
assert(configNames.length > 0, 'MEETINGS_EVAL_CONFIG names no configuration')

/** Sent as a live microphone would: each 100 ms of sound once it has been heard. */
const CHUNK_MS = 100
const CHUNK_SAMPLES = (SPEECH_INPUT_SAMPLE_RATE * CHUNK_MS) / 1_000
const READY_TIMEOUT_MS = 20_000
/** After the end, results are complete once nothing has arrived for this long... */
const SETTLE_QUIET_MS = 8_000
/** ...and at least this long has passed, for late diarization, merges and names... */
const SETTLE_MIN_MS = 10_000
/** ...or, failing both, after this long. */
const SETTLE_MAX_MS = 90_000
/** How far from a reference word a hypothesis word may fall and still be compared with it. */
const NEAREST_REFERENCE_MS = 500
/**
 * The meeting app's speaking indicator, as simulated from the reference: it lights this long after
 * a person starts, and holds this long after they stop, over their words joined across short gaps.
 */
const INDICATOR_LAG_MS = 700
const INDICATOR_HOLD_MS = 1_000
const INDICATOR_JOIN_MS = 1_000

interface EvalConfig {
  description: string
  /** Whether the session is given the meeting's scenario terms. */
  keyterms: boolean
  /** Query parameters set on the session URL over what the server builds. */
  params: Readonly<Record<string, string>>
  /** Transcribes the whole recording at once with the batch API, as after Stop, instead. */
  batch?: {
    /** How the audio is sent: as recorded, or encoded as the desktop encodes it. */
    audio: 'wav' | 'opus24' | 'opus16'
    /** Whether ElevenLabs is told how many people speak, as invitees would tell it. */
    numSpeakers: boolean
  }
}

/** Every configuration differs from production in this one place. */
const CONFIGS: Readonly<Record<string, EvalConfig>> = {
  baseline: {
    description:
      "Production: the server's meeting session for the others track, diarized, with speaker names inferred. Production also sends the meeting's key terms (owner, organization, invitees); AMI meetings have none of that, so none are sent here",
    keyterms: false,
    params: {},
  },
  keyterms: {
    description:
      "Production plus the scenario's domain terms in place of meeting key terms (AMI has no real names, so this mostly checks they do no harm)",
    keyterms: true,
    params: {},
  },
  turn: {
    description: 'Production with commit_strategy=turn_prediction instead of vad',
    keyterms: false,
    params: { commit_strategy: 'turn_prediction' },
  },
  'no-names': {
    description: 'Production without infer_speaker_names, to see what naming speakers costs',
    keyterms: false,
    params: { infer_speaker_names: 'false' },
  },
  batch: {
    description: "The server's batch request after Stop (scribe_v3), the WAV as recorded",
    keyterms: false,
    params: {},
    batch: { audio: 'wav', numSpeakers: false },
  },
  'batch-opus24': {
    description: 'Batch, with the audio encoded as the desktop does: Opus at 24 kbps',
    keyterms: false,
    params: {},
    batch: { audio: 'opus24', numSpeakers: false },
  },
  'batch-opus16': {
    description: 'Batch, with the audio encoded as Opus at 16 kbps',
    keyterms: false,
    params: {},
    batch: { audio: 'opus16', numSpeakers: false },
  },
  'batch-numspeakers': {
    description: 'Batch, told how many people speak (an upper bound on what invitees would give)',
    keyterms: false,
    params: {},
    batch: { audio: 'wav', numSpeakers: true },
  },
  'batch-keyterms': {
    description: "Batch with the scenario's domain terms",
    keyterms: true,
    params: {},
    batch: { audio: 'wav', numSpeakers: false },
  },
}

/** How long one batch transcription is waited for. */
const BATCH_TIMEOUT_MS = 15 * 60_000
/** The desktop's own Opus settings, at each bitrate measured. */
const OPUS_BITRATES = { opus24: '24k', opus16: '16k' } as const

/** The AMI ES, IS and TS meetings are teams designing a remote control; EN meetings are unscripted. */
const DESIGN_SCENARIO_TERMS = [
  'remote control',
  'Real Reaction',
  'project manager',
  'industrial designer',
  'user interface designer',
  'marketing expert',
  'functional design',
  'conceptual design',
  'detailed design',
  'scroll wheel',
  'LCD',
  'kinetic',
  'prototype',
  'titanium',
]

function keytermsFor(meetingId: string): string[] {
  return /^(ES|IS|TS)/.test(meetingId) ? DESIGN_SCENARIO_TERMS : []
}

interface ReferenceWord {
  text: string
  startMs: number
  endMs: number
  speaker: string
}

interface Meeting {
  id: string
  pcm: Int16Array
  reference: ReferenceWord[]
  referenceSpeakers: string[]
}

interface ReceivedSegment extends SpeechSegment {
  receivedMs: number
}

interface SessionRecord {
  segments: ReceivedSegment[]
  speakers: { index: number; speaker: string; receivedMs: number }[]
  merges: { from: string; to: string; receivedMs: number }[]
  names: { names: Record<string, string>; receivedMs: number }[]
  partials: number
  /** When the provider closed the session, relative to the stream's start. */
  closedMs: number | null
  endedMs: number | null
  maxUnansweredMs: number
  maxBacklogBytes: number
  /** What the protocol counted of telling speakers apart, once the session is over. */
  speakerStats: SpeakerStats | null
  /**
   * Whether lines arrived as they were said. A batch transcript arrives whole after the audio, so
   * it has no commit or label latency to speak of.
   */
  live: boolean
}

function isReferenceWord(value: unknown): value is ReferenceWord {
  return (
    isRecordLike(value) &&
    typeof value.text === 'string' &&
    typeof value.startMs === 'number' &&
    typeof value.endMs === 'number' &&
    typeof value.speaker === 'string'
  )
}

/** The samples of a 16 kHz mono PCM16 WAV file, refusing any other format. */
function readPcm(file: Buffer, name: string): Int16Array {
  assert.equal(file.toString('ascii', 0, 4), 'RIFF', `${name} is not a WAV file`)
  assert.equal(file.toString('ascii', 8, 12), 'WAVE', `${name} is not a WAV file`)
  let format: { code: number; channels: number; rate: number; bits: number } | null = null
  for (let offset = 12; offset + 8 <= file.length;) {
    const id = file.toString('ascii', offset, offset + 4)
    const size = file.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      format = {
        code: file.readUInt16LE(body),
        channels: file.readUInt16LE(body + 2),
        rate: file.readUInt32LE(body + 4),
        bits: file.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      assert.deepEqual(
        format,
        { code: 1, channels: 1, rate: SPEECH_INPUT_SAMPLE_RATE, bits: 16 },
        `${name} must be 16 kHz mono PCM16`
      )
      const end = Math.min(body + size, file.length)
      const bytes = new Uint8Array(file.subarray(body, end - ((end - body) % 2)))
      return new Int16Array(bytes.buffer)
    }
    offset = body + size + (size % 2)
  }
  throw new Error(`${name} has no audio`)
}

async function loadMeetings(): Promise<Meeting[]> {
  const files = new Set(await readdir(dataDir))
  const ids = [...files]
    .filter((file) => file.endsWith('.wav') && files.has(file.replace(/\.wav$/, '.json')))
    .map((file) => file.replace(/\.wav$/, ''))
    .sort()
  assert(ids.length > 0, `${dataDir} holds no <id>.wav with its <id>.json`)
  return Promise.all(
    ids.map(async (id) => {
      const parsed: unknown = JSON.parse(await readFile(join(dataDir, `${id}.json`), 'utf8'))
      assert(isRecordLike(parsed) && Array.isArray(parsed.words), `${id}.json has no words`)
      const reference = parsed.words.filter(isReferenceWord)
      assert.equal(reference.length, parsed.words.length, `${id}.json has malformed words`)
      reference.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
      return {
        id,
        pcm: readPcm(await readFile(join(dataDir, `${id}.wav`)), `${id}.wav`),
        reference,
        referenceSpeakers: [...new Set(reference.map(({ speaker }) => speaker))].sort(),
      }
    })
  )
}

/** Opens a session as the server does for a meeting's others track, with the config's changes. */
async function openSession(meetingId: string, config: EvalConfig): Promise<SpeechSession> {
  const session = await elevenLabsSpeechAdapter.createSession({
    purpose: 'meeting',
    diarize: true,
    maxMs: MEETING_SPEECH_SESSION_MAX_MS,
    userId: 'meetings-eval',
    keyterms: config.keyterms ? keytermsFor(meetingId) : [],
  })
  const url = new URL(session.url)
  for (const [name, value] of Object.entries(config.params)) url.searchParams.set(name, value)
  session.url = url.toString()
  return session
}

/** The session URL's choices, without its single-use token. */
function sessionChoices(session: SpeechSession): Record<string, string | string[]> {
  const params = new URL(session.url).searchParams
  params.delete('token')
  const choices: Record<string, string | string[]> = {}
  for (const name of new Set(params.keys())) {
    const values = params.getAll(name)
    choices[name] = values.length === 1 ? values[0] : values
  }
  return choices
}

/** Streams one meeting through one session and records everything that comes back, with times. */
async function transcribe(meeting: Meeting, session: SpeechSession): Promise<SessionRecord> {
  const record: SessionRecord = {
    segments: [],
    speakers: [],
    merges: [],
    names: [],
    partials: 0,
    closedMs: null,
    endedMs: null,
    maxUnansweredMs: 0,
    maxBacklogBytes: 0,
    speakerStats: null,
    live: true,
  }
  let streamStart = performance.now()
  let lastEventAt = streamStart
  const at = () => {
    lastEventAt = performance.now()
    return Math.round(lastEventAt - streamStart)
  }
  let markReady: () => void = () => {}
  const ready = new Promise<void>((resolve) => {
    markReady = resolve
  })
  const events: SpeechSessionEvents = {
    onReady: () => markReady(),
    onPartial: () => {
      at()
      record.partials += 1
    },
    onSegment: (segment) => record.segments.push({ ...segment, receivedMs: at() }),
    onSpeaker: (index, speaker) => {
      // Null is a segment it recognized nobody in, which leaves the line without a speaker.
      if (speaker !== null) record.speakers.push({ index, speaker, receivedMs: at() })
    },
    onSpeakersMerged: (from, to) => record.merges.push({ from, to, receivedMs: at() }),
    onSpeakerNames: (names) =>
      record.names.push({ names: Object.fromEntries(names), receivedMs: at() }),
    onClosed: () => {
      record.closedMs = at()
      markReady()
    },
  }
  const connection = connectSpeech(session, events)
  try {
    await Promise.race([
      ready,
      sleep(READY_TIMEOUT_MS).then(() => {
        throw new Error('The session never became ready')
      }),
    ])
    if (record.closedMs !== null)
      throw new Error('The provider closed the session before it was ready')
    streamStart = performance.now()
    for (let chunk = 0; chunk * CHUNK_SAMPLES < meeting.pcm.length; chunk++) {
      const due = streamStart + (chunk + 1) * CHUNK_MS
      const wait = due - performance.now()
      if (wait > 0) await sleep(wait)
      if (record.closedMs !== null) throw new Error('The provider closed the session mid-stream')
      connection.sendAudio(meeting.pcm.subarray(chunk * CHUNK_SAMPLES, (chunk + 1) * CHUNK_SAMPLES))
      record.maxUnansweredMs = Math.max(record.maxUnansweredMs, connection.unansweredMs)
      record.maxBacklogBytes = Math.max(record.maxBacklogBytes, connection.backlog)
    }
    connection.end()
    const endedAt = performance.now()
    record.endedMs = Math.round(endedAt - streamStart)
    while (record.closedMs === null) {
      const now = performance.now()
      const settled = now - lastEventAt >= SETTLE_QUIET_MS && now - endedAt >= SETTLE_MIN_MS
      if (settled || now - endedAt >= SETTLE_MAX_MS) break
      await sleep(250)
    }
    return record
  } finally {
    // Closing reports any segment still waiting for who spoke it.
    connection.close()
    record.speakerStats = connection.speakerStats ? { ...connection.speakerStats } : null
  }
}

/** Which label each label became, applying merges in the order they arrived. */
function mergedLabels(merges: SessionRecord['merges']): (label: string) => string {
  const canonical = new Map<string, string>()
  for (const { from, to } of merges) {
    const target = canonical.get(to) ?? to
    if (target === from) continue
    for (const [label, current] of canonical) if (current === from) canonical.set(label, target)
    canonical.set(from, target)
  }
  return (label) => canonical.get(label) ?? label
}

const FILLERS = new Set([
  'um',
  'uh',
  'uhm',
  'umm',
  'hmm',
  'hm',
  'mm',
  'mmm',
  'mhm',
  'mm-hmm',
  'uh-huh',
  'er',
  'erm',
  'ah',
])

/**
 * Words as scored: lowercase, without punctuation, bracketed sound events, or fillers that AMI
 * transcribes and ASR usually drops. Numbers are not spelled out, so digits count as errors.
 */
function normalizeWords(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\([^)]*\)|\[[^\]]*\]|<[^>]*>/g, ' ')
    .replace(/[^\p{L}\p{N}'\-\s]/gu, ' ')
    .split(/\s+/)
    .map((token) => token.replace(/^['-]+|['-]+$/g, ''))
    .filter((token) => token && !FILLERS.has(token))
    .flatMap((token) => token.split('-').filter(Boolean))
}

interface Alignment {
  referenceWords: number
  hypothesisWords: number
  substitutions: number
  deletions: number
  insertions: number
}

/** Levenshtein word alignment in two rows, keeping each cell's error counts. */
function alignWords(reference: string[], hypothesis: string[]): Alignment {
  const width = hypothesis.length + 1
  let cost = new Uint32Array(width)
  let sub = new Uint32Array(width)
  let del = new Uint32Array(width)
  let ins = new Uint32Array(width)
  for (let j = 0; j < width; j++) {
    cost[j] = j
    ins[j] = j
  }
  for (let i = 1; i <= reference.length; i++) {
    const nextCost = new Uint32Array(width)
    const nextSub = new Uint32Array(width)
    const nextDel = new Uint32Array(width)
    const nextIns = new Uint32Array(width)
    nextCost[0] = i
    nextDel[0] = i
    for (let j = 1; j < width; j++) {
      const match = reference[i - 1] === hypothesis[j - 1]
      const diagonal = cost[j - 1] + (match ? 0 : 1)
      const up = cost[j] + 1
      const left = nextCost[j - 1] + 1
      if (diagonal <= up && diagonal <= left) {
        nextCost[j] = diagonal
        nextSub[j] = sub[j - 1] + (match ? 0 : 1)
        nextDel[j] = del[j - 1]
        nextIns[j] = ins[j - 1]
      } else if (up <= left) {
        nextCost[j] = up
        nextSub[j] = sub[j]
        nextDel[j] = del[j] + 1
        nextIns[j] = ins[j]
      } else {
        nextCost[j] = left
        nextSub[j] = nextSub[j - 1]
        nextDel[j] = nextDel[j - 1]
        nextIns[j] = nextIns[j - 1] + 1
      }
    }
    cost = nextCost
    sub = nextSub
    del = nextDel
    ins = nextIns
  }
  const last = width - 1
  return {
    referenceWords: reference.length,
    hypothesisWords: hypothesis.length,
    substitutions: sub[last],
    deletions: del[last],
    insertions: ins[last],
  }
}

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]
}

function ratio(part: number, whole: number): number | null {
  return whole === 0 ? null : part / whole
}

/** Reference words that overlap [startMs, endMs), found from the first that could. */
function overlapping(
  reference: ReferenceWord[],
  longestMs: number,
  startMs: number,
  endMs: number
): ReferenceWord[] {
  let low = 0
  let high = reference.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (reference[middle].startMs < startMs - longestMs) low = middle + 1
    else high = middle
  }
  const found: ReferenceWord[] = []
  for (let i = low; i < reference.length && reference[i].startMs < endMs; i++) {
    if (reference[i].endMs > startMs) found.push(reference[i])
  }
  return found
}

/** Who ended up speaking each segment: its last label, as in the desktop's transcript, after merges. */
function finalSpeakers(record: SessionRecord): (index: number | null) => string | null {
  const resolve = mergedLabels(record.merges)
  const lastSpeaker = new Map(record.speakers.map(({ index, speaker }) => [index, speaker]))
  return (index) => {
    const label = index === null ? undefined : lastSpeaker.get(index)
    return label === undefined ? null : resolve(label)
  }
}

/** Who a meeting app would have shown speaking, simulated from the reference. */
function simulatedTurns(reference: readonly ReferenceWord[]): SpeakerTurn[] {
  const turns: SpeakerTurn[] = []
  const open = new Map<string, SpeakerTurn>()
  for (const word of [...reference].sort((a, b) => a.startMs - b.startMs)) {
    const turn = open.get(word.speaker)
    if (turn && word.startMs - (turn.endMs - INDICATOR_HOLD_MS) <= INDICATOR_JOIN_MS) {
      turn.endMs = Math.max(turn.endMs, word.endMs + INDICATOR_HOLD_MS)
      continue
    }
    const next: SpeakerTurn = {
      kind: 'speaking',
      name: word.speaker,
      startMs: word.startMs + INDICATOR_LAG_MS,
      endMs: word.endMs + INDICATOR_HOLD_MS,
    }
    turns.push(next)
    open.set(word.speaker, next)
  }
  return turns.filter(({ startMs, endMs }) => endMs > startMs)
}

/** Scores one session's record against the meeting's reference. */
function score(meeting: Meeting, record: SessionRecord) {
  const speakerAt = finalSpeakers(record)
  const speakerOf = (segment: SpeechSegment) => speakerAt(segment.index)
  const firstSpeaker = new Map<number, { speaker: string; receivedMs: number }>()
  for (const entry of record.speakers) {
    if (!firstSpeaker.has(entry.index)) firstSpeaker.set(entry.index, entry)
  }

  const spoken = record.segments.filter(({ text }) => text.trim())
  const labeled = spoken.filter((segment) => speakerOf(segment) !== null)
  const speakerBeforeSegment = record.segments.filter((segment) => {
    const first = segment.index === null ? undefined : firstSpeaker.get(segment.index)
    return first !== undefined && first.receivedMs < segment.receivedMs
  }).length
  // A batch transcript has no latency of its own: its percentiles come out n/a.
  const labelDelays = record.live
    ? record.segments.flatMap((segment) => {
        const first = segment.index === null ? undefined : firstSpeaker.get(segment.index)
        return first ? [first.receivedMs - segment.receivedMs] : []
      })
    : []
  const commitDelays = record.live
    ? record.segments.flatMap(({ words, receivedMs }) => {
        const lastWord = words?.filter((word) => word.spoken).at(-1)
        return lastWord ? [receivedMs - lastWord.endMs] : []
      })
    : []

  const alignment = alignWords(
    meeting.reference.flatMap(({ text }) => normalizeWords(text)),
    record.segments.flatMap(({ text }) => normalizeWords(text))
  )

  const longestMs = Math.max(0, ...meeting.reference.map(({ startMs, endMs }) => endMs - startMs))
  const timedWords = record.segments.flatMap((segment) => {
    const speaker = speakerOf(segment)
    return (segment.words ?? [])
      .filter((word) => word.spoken)
      .map(({ startMs, endMs }) => ({ startMs, endMs, speaker }))
  })
  const overlapMs = new Map<string, Map<string, number>>()
  for (const word of timedWords) {
    if (word.speaker === null) continue
    const row = overlapMs.get(word.speaker) ?? new Map<string, number>()
    overlapMs.set(word.speaker, row)
    for (const ref of overlapping(meeting.reference, longestMs, word.startMs, word.endMs)) {
      const shared = Math.min(word.endMs, ref.endMs) - Math.max(word.startMs, ref.startMs)
      row.set(ref.speaker, (row.get(ref.speaker) ?? 0) + shared)
    }
  }
  const mapping: Record<string, string | null> = {}
  for (const [speaker, row] of overlapMs) {
    const [best] = [...row].sort(([, a], [, b]) => b - a)
    mapping[speaker] = best?.[0] ?? null
  }
  const appNames = nameVoices({
    others: record.segments.flatMap((segment) => {
      const label = speakerOf(segment)
      const words = (segment.words ?? []).filter((word) => word.spoken)
      if (label === null || words.length === 0) return []
      return [
        {
          label,
          startMs: Math.min(...words.map(({ startMs }) => startMs)),
          endMs: Math.max(...words.map(({ endMs }) => endMs)),
        },
      ]
    }),
    me: [],
    turns: simulatedTurns(meeting.reference),
    ownerName: null,
  })
  /**
   * The strict score's pairing: each voice to at most one real speaker and back, largest overlap
   * first, so a person split into two voices loses the words of the second.
   */
  const strictMapping: Record<string, string> = {}
  const taken = new Set<string>()
  const pairs = [...overlapMs].flatMap(([speaker, row]) =>
    [...row].map(([reference, ms]) => ({ speaker, reference, ms }))
  )
  for (const { speaker, reference } of pairs.sort((a, b) => b.ms - a.ms)) {
    if (speaker in strictMapping || taken.has(reference)) continue
    strictMapping[speaker] = reference
    taken.add(reference)
  }
  let compared = 0
  let correct = 0
  let unmatched = 0
  let strictCompared = 0
  let strictCorrect = 0
  let named = 0
  let namedRight = 0
  for (const word of timedWords) {
    const middle = (word.startMs + word.endMs) / 2
    let truth = overlapping(meeting.reference, longestMs, middle, middle + 1)
    if (truth.length === 0) {
      const near = overlapping(
        meeting.reference,
        longestMs,
        middle - NEAREST_REFERENCE_MS,
        middle + NEAREST_REFERENCE_MS
      )
      const distance = (ref: ReferenceWord) => Math.max(ref.startMs - middle, middle - ref.endMs, 0)
      const [nearest] = near.sort((a, b) => distance(a) - distance(b))
      truth = nearest ? [nearest] : []
    }
    if (truth.length === 0) {
      unmatched += 1
      continue
    }
    // A word with no speaker counts against the strict score only.
    strictCompared += 1
    if (word.speaker === null) continue
    compared += 1
    const mapped = mapping[word.speaker]
    if (truth.some(({ speaker }) => speaker === mapped)) correct += 1
    const paired = strictMapping[word.speaker]
    if (truth.some(({ speaker }) => speaker === paired)) strictCorrect += 1
    const appName = appNames.get(word.speaker)
    if (appName) {
      named += 1
      if (truth.some(({ speaker }) => speaker === appName)) namedRight += 1
    }
  }

  const finalNames = record.names.at(-1)?.names ?? null
  const hypothesisSpeakers = new Set(labeled.flatMap((segment) => speakerOf(segment) ?? []))
  return {
    wer: ratio(
      alignment.substitutions + alignment.deletions + alignment.insertions,
      alignment.referenceWords
    ),
    alignment,
    segments: record.segments.length,
    spokenSegments: spoken.length,
    segmentsWithoutIndex: record.segments.filter(({ index }) => index === null).length,
    labelCoverage: ratio(labeled.length, spoken.length),
    labeledSegments: labeled.length,
    speakerAttribution: {
      accuracy: ratio(correct, compared),
      correctWords: correct,
      comparedWords: compared,
      strictAccuracy: ratio(strictCorrect, strictCompared),
      strictCorrectWords: strictCorrect,
      strictComparedWords: strictCompared,
      wordsWithoutReference: unmatched,
      wordsWithoutSpeaker: timedWords.filter(({ speaker }) => speaker === null).length,
      hypothesisSpeakers: hypothesisSpeakers.size,
      referenceSpeakers: meeting.referenceSpeakers.length,
      mapping,
      overlapSeconds: Object.fromEntries(
        [...overlapMs].map(([speaker, row]) => [
          speaker,
          Object.fromEntries([...row].map(([ref, ms]) => [ref, Math.round(ms / 100) / 10])),
        ])
      ),
    },
    names: finalNames,
    namedSpeakers: finalNames ? Object.keys(finalNames).length : 0,
    splitSegments: record.speakerStats?.split ?? 0,
    lateSegments: record.speakerStats?.late ?? 0,
    /** Voices named after a simulated meeting-app speaking indicator, as the server names them. */
    appNames: {
      namedWords: named,
      rightWords: namedRight,
      comparedWords: compared,
      coverage: ratio(named, compared),
      accuracy: ratio(namedRight, named),
    },
    ordering: {
      speakerBeforeSegment,
      merges: record.merges.length,
      labelDelayMsP50: percentile(labelDelays, 0.5),
      labelDelayMsP90: percentile(labelDelays, 0.9),
    },
    latency: {
      commitDelayMsP50: percentile(commitDelays, 0.5),
      commitDelayMsP90: percentile(commitDelays, 0.9),
      maxUnansweredMs: Math.round(record.maxUnansweredMs),
      maxBacklogBytes: record.maxBacklogBytes,
    },
  }
}

type MeetingScore = ReturnType<typeof score>

interface MeetingRun {
  meeting: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: string
  session?: Record<string, string | string[]>
  score?: MeetingScore
  transcript?: { index: number | null; speaker: string | null; text: string }[]
  record?: SessionRecord
}

/** The meeting's audio as the batch configuration sends it. */
function batchAudio(meeting: Meeting, audio: 'wav' | 'opus24' | 'opus16'): Promise<Blob> {
  const wav = join(dataDir, `${meeting.id}.wav`)
  if (audio === 'wav') return readFile(wav).then((bytes) => new Blob([new Uint8Array(bytes)]))
  const encoded = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', wav, '-ac', '1', '-ar', '16000', '-c:a', 'libopus'].concat([
      '-b:a',
      OPUS_BITRATES[audio],
      '-application',
      'voip',
      '-f',
      'ogg',
      '-',
    ]),
    { maxBuffer: 512 * 1024 * 1024 }
  )
  return Promise.resolve(new Blob([new Uint8Array(encoded)]))
}

/**
 * Transcribes a meeting with the batch API exactly as the server's request builder asks, and
 * turns the words into lines with the server's own line builder, reported as a session would have
 * reported them: each line's voice known at once, its names once at the end.
 */
async function transcribeInBatch(
  meeting: Meeting,
  config: EvalConfig & { batch: NonNullable<EvalConfig['batch']> }
): Promise<{
  record: SessionRecord
  choices: Record<string, string | string[]>
  fields: string[]
}> {
  const request = {
    diarize: true,
    keyterms: config.keyterms ? keytermsFor(meeting.id) : [],
    ...(config.batch.numSpeakers ? { numSpeakers: meeting.referenceSpeakers.length } : {}),
  }
  const audio = await batchAudio(meeting, config.batch.audio)
  const started = performance.now()
  const transcript = await transcribeBatch(
    {
      ...request,
      source: {
        file: audio,
        name: `${meeting.id}.${config.batch.audio === 'wav' ? 'wav' : 'ogg'}`,
      },
    },
    { signal: AbortSignal.timeout(BATCH_TIMEOUT_MS) }
  )
  const latencyMs = Math.round(performance.now() - started)
  const lines = buildLines(transcript.words, 'others', [])
  const words = transcript.words.map((word) => ({
    text: word.text,
    startMs: Math.round(word.start * 1_000),
    endMs: Math.round(word.end * 1_000),
    speaker: word.speakerId,
  }))
  const record: SessionRecord = {
    segments: lines.map((line, index) => ({
      index,
      text: line.text,
      words: words
        .filter(
          (word) =>
            word.speaker === line.voice && word.startMs >= line.startMs && word.endMs <= line.endMs
        )
        .map(({ text, startMs, endMs }) => ({ text, startMs, endMs, spoken: true })),
      receivedMs: latencyMs,
    })),
    speakers: lines.flatMap((line, index) =>
      line.voice ? [{ index, speaker: line.voice, receivedMs: latencyMs }] : []
    ),
    merges: [],
    names: [{ names: transcript.speakerNames, receivedMs: latencyMs }],
    partials: 0,
    closedMs: latencyMs,
    endedMs: 0,
    maxUnansweredMs: 0,
    maxBacklogBytes: 0,
    speakerStats: null,
    live: false,
  }
  const { body } = buildBatchRequest({ ...request, source: { url: 'https://example.invalid' } })
  const choices: Record<string, string | string[]> = {
    audio: config.batch.audio,
  }
  for (const name of new Set(body.keys())) {
    if (name === 'source_url') continue
    const values = body.getAll(name).map(String)
    choices[name] = values.length === 1 ? values[0] : values
  }
  return { record, choices, fields: transcript.fields }
}

async function runMeeting(meeting: Meeting, config: EvalConfig): Promise<MeetingRun> {
  const started = performance.now()
  try {
    if (config.batch) {
      const { record, choices, fields } = await transcribeInBatch(meeting, {
        ...config,
        batch: config.batch,
      })
      const meetingScore = score(meeting, record)
      logger.info('Meeting transcribed in batch', {
        meeting: meeting.id,
        wer: meetingScore.wer,
        speakerAccuracy: meetingScore.speakerAttribution.accuracy,
        fields,
      })
      return {
        meeting: meeting.id,
        status: 'passed',
        durationMs: Math.round(performance.now() - started),
        session: { ...choices, answerFields: fields },
        score: meetingScore,
        transcript: record.segments.map(({ index, text }) => ({
          index,
          speaker: record.speakers.find((entry) => entry.index === index)?.speaker ?? null,
          text,
        })),
        record,
      }
    }
    const session = await openSession(meeting.id, config)
    const record = await transcribe(meeting, session)
    const speakerAt = finalSpeakers(record)
    const meetingScore = score(meeting, record)
    logger.info('Meeting transcribed', {
      meeting: meeting.id,
      wer: meetingScore.wer,
      labelCoverage: meetingScore.labelCoverage,
    })
    return {
      meeting: meeting.id,
      status: 'passed',
      durationMs: Math.round(performance.now() - started),
      session: sessionChoices(session),
      score: meetingScore,
      transcript: record.segments.map(({ index, text }) => ({
        index,
        speaker: speakerAt(index),
        text,
      })),
      record,
    }
  } catch (error) {
    const message = getErrorMessage(error)
    logger.error('Meeting failed', { meeting: meeting.id, error: message })
    return {
      meeting: meeting.id,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: message,
    }
  }
}

/** Totals over every scored meeting: rates are pooled over words and segments, not averaged. */
function aggregate(runs: MeetingRun[]) {
  const scores = runs.flatMap(({ score: meetingScore }) => (meetingScore ? [meetingScore] : []))
  const sum = (pick: (meetingScore: MeetingScore) => number) =>
    scores.reduce((total, meetingScore) => total + pick(meetingScore), 0)
  const errors = sum(
    ({ alignment }) => alignment.substitutions + alignment.deletions + alignment.insertions
  )
  return {
    meetings: scores.length,
    failed: runs.length - scores.length,
    wer: ratio(
      errors,
      sum(({ alignment }) => alignment.referenceWords)
    ),
    labelCoverage: ratio(
      sum(({ labeledSegments }) => labeledSegments),
      sum(({ spokenSegments }) => spokenSegments)
    ),
    speakerAccuracy: ratio(
      sum(({ speakerAttribution }) => speakerAttribution.correctWords),
      sum(({ speakerAttribution }) => speakerAttribution.comparedWords)
    ),
    strictSpeakerAccuracy: ratio(
      sum(({ speakerAttribution }) => speakerAttribution.strictCorrectWords),
      sum(({ speakerAttribution }) => speakerAttribution.strictComparedWords)
    ),
    hypothesisSpeakers: sum(({ speakerAttribution }) => speakerAttribution.hypothesisSpeakers),
    referenceSpeakers: sum(({ speakerAttribution }) => speakerAttribution.referenceSpeakers),
    namedSpeakers: sum(({ namedSpeakers }) => namedSpeakers),
    appNameCoverage: ratio(
      sum(({ appNames }) => appNames.namedWords),
      sum(({ appNames }) => appNames.comparedWords)
    ),
    appNameAccuracy: ratio(
      sum(({ appNames }) => appNames.rightWords),
      sum(({ appNames }) => appNames.namedWords)
    ),
    speakerBeforeSegment: sum(({ ordering }) => ordering.speakerBeforeSegment),
    segments: sum(({ segments }) => segments),
    splitSegments: sum(({ splitSegments }) => splitSegments),
    lateSegments: sum(({ lateSegments }) => lateSegments),
  }
}

function gitRevision(): { sha: string | null; dirty: boolean | null } {
  try {
    const run = (args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
    return { sha: run(['rev-parse', 'HEAD']), dirty: run(['status', '--porcelain']) !== '' }
  } catch {
    return { sha: null, dirty: null }
  }
}

const percent = (value: number | null) => (value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`)
const millis = (value: number | null) => (value === null ? 'n/a' : `${value} ms`)

interface ConfigRun {
  config: string
  description: string
  keyterms: boolean
  params: Readonly<Record<string, string>>
  meetings: MeetingRun[]
  aggregate: ReturnType<typeof aggregate>
}

function summary(report: { gitSha: string | null; startedAt: string; runs: ConfigRun[] }): string {
  const lines = [
    '# Meeting transcription quality',
    '',
    `Commit \`${report.gitSha ?? 'unknown'}\`, started ${report.startedAt}. ElevenLabs sessions built by the server for the others track, streamed at real-time pace; the desktop's track splitting and session hand-over are not exercised. AMI Meeting Corpus (CC BY 4.0) excerpts.`,
    '',
  ]
  for (const run of report.runs) {
    const total = run.aggregate
    lines.push(
      `## ${run.config}`,
      '',
      run.description,
      '',
      '| Meeting | WER | Lines with a speaker | Speaker accuracy | Strict | Speakers (found/real) | Split / late | Speaker before line | Commit p50 / p90 | Names | App names (words named / right) |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'
    )
    for (const meetingRun of run.meetings) {
      const s = meetingRun.score
      if (!s) {
        lines.push(
          `| ${meetingRun.meeting} | failed: ${meetingRun.error ?? 'unknown'} | | | | | | | | | |`
        )
        continue
      }
      lines.push(
        `| ${meetingRun.meeting} | ${percent(s.wer)} | ${percent(s.labelCoverage)} (${s.labeledSegments}/${s.spokenSegments}) | ${percent(s.speakerAttribution.accuracy)} | ${percent(s.speakerAttribution.strictAccuracy)} | ${s.speakerAttribution.hypothesisSpeakers}/${s.speakerAttribution.referenceSpeakers} | ${s.splitSegments} / ${s.lateSegments} | ${s.ordering.speakerBeforeSegment} | ${millis(s.latency.commitDelayMsP50)} / ${millis(s.latency.commitDelayMsP90)} | ${s.names ? Object.values(s.names).join(', ') || 'none' : 'none'} | ${percent(s.appNames.coverage)} / ${percent(s.appNames.accuracy)} |`
      )
    }
    lines.push(
      `| **All** | **${percent(total.wer)}** | **${percent(total.labelCoverage)}** | **${percent(total.speakerAccuracy)}** | **${percent(total.strictSpeakerAccuracy)}** | ${total.hypothesisSpeakers}/${total.referenceSpeakers} | ${total.splitSegments} / ${total.lateSegments} | ${total.speakerBeforeSegment} | | ${total.namedSpeakers} named | ${percent(total.appNameCoverage)} / ${percent(total.appNameAccuracy)} |`,
      ''
    )
  }
  return lines.join('\n')
}

const unknownConfigs = configNames.filter((name) => !Object.hasOwn(CONFIGS, name))
assert(
  unknownConfigs.length === 0,
  `Unknown MEETINGS_EVAL_CONFIG ${unknownConfigs.join(', ')}; choose from ${Object.keys(CONFIGS).join(', ')}`
)
const meetings = await loadMeetings()
const concurrency = Number(process.env.MEETINGS_EVAL_CONCURRENCY ?? meetings.length)
assert(
  Number.isInteger(concurrency) && concurrency > 0,
  'MEETINGS_EVAL_CONCURRENCY must be a positive integer'
)
const startedAt = new Date().toISOString()
const { sha: gitSha, dirty } = gitRevision()
logger.info('Starting', {
  meetings: meetings.map(({ id }) => id),
  configs: configNames,
  concurrency,
})

const runs: ConfigRun[] = []
for (const name of configNames) {
  const config = CONFIGS[name]
  logger.info('Running configuration', { config: name })
  const meetingRuns = await mapWithConcurrency(meetings, concurrency, (meeting) =>
    runMeeting(meeting, config)
  )
  runs.push({
    config: name,
    description: config.description,
    keyterms: config.keyterms,
    params: config.params,
    meetings: meetingRuns,
    aggregate: aggregate(meetingRuns),
  })
}

const report = {
  suite: 'meetings-transcription',
  note: "Measures the server's session settings and the shared speech protocol as the desktop uses them; the desktop's speech-track splitting and session hand-over are not exercised.",
  startedAt,
  finishedAt: new Date().toISOString(),
  gitSha,
  gitDirty: dirty,
  dataDir,
  audioSeconds: Object.fromEntries(
    meetings.map(({ id, pcm }) => [id, pcm.length / SPEECH_INPUT_SAMPLE_RATE])
  ),
  pacing: {
    chunkMs: CHUNK_MS,
    settleQuietMs: SETTLE_QUIET_MS,
    settleMinMs: SETTLE_MIN_MS,
    settleMaxMs: SETTLE_MAX_MS,
  },
  runs,
  checks: runs.flatMap(({ config, meetings: meetingRuns }) =>
    meetingRuns.map(({ meeting, status, durationMs, error }) => ({
      name: `${config}/${meeting}`,
      status,
      durationMs,
      ...(error ? { error } : {}),
    }))
  ),
}
await mkdir(dirname(reportPath), { recursive: true })
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
const summaryPath = `${reportPath.replace(/\.json$/, '')}.md`
await writeFile(summaryPath, `${summary(report)}\n`)
for (const run of runs)
  logger.info('Configuration result', { config: run.config, ...run.aggregate })
logger.info('Report written', { reportPath, summaryPath })
process.exit(report.checks.every(({ status }) => status === 'passed') ? 0 : 1)
