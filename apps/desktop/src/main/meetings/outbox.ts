/**
 * The meetings this Mac still owes Sim something for: lines Sim has not stored, a Stop it has not
 * heard, or the line count of a meeting that can still be resumed. One file per account, encrypted
 * with Electron safeStorage and written atomically; without OS encryption it lives in memory only.
 * It holds text, never sound.
 */
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toArray } from '@sim/utils/object'
import { safeStorage } from 'electron'
import {
  readFileWithinLimit,
  removeFileIfPresent,
  writeJsonFileAtomically,
} from '@/main/atomic-json-file'
import type { MeetingTarget, SpeakerLabel, TranscriptLine } from '@/main/meetings/client'

const logger = createLogger('MeetingOutbox')

const VERSION = 1
/** Far above the text of several offline meetings. */
const MAX_FILE_BYTES = 64 * 1024 * 1024
export const UNSENT_LINE_LIFETIME_MS = 7 * 24 * 60 * 60_000
/** How long Sim lets a stopped meeting be resumed. */
export const RESUME_WINDOW_MS = 30 * 60_000

/**
 * - `recording`: being recorded now, or when the app last ran.
 * - `stopping`: lines are sent, then Stop.
 * - `ended`: Sim already ended it; lines are sent, and nothing after.
 * - `stopped`: nothing is owed; kept while it can be resumed.
 */
type Stage = 'recording' | 'stopping' | 'ended' | 'stopped'

interface UnsentLine extends TranscriptLine {
  heardAt: number
}

export interface OutboxMeeting extends MeetingTarget {
  title: string
  startedAt: string
  /** When the meeting started by this Mac's clock, which its line times count from. */
  zeroAt: number
  capture: number
  nextSeq: number
  stage: Stage
  stoppedAt: number | null
  lines: UnsentLine[]
  /** Speakers learned since their lines were heard. */
  speakers: SpeakerLabel[]
}

interface EncryptionProvider {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export interface MeetingOutbox {
  /** Reads the file, dropping whatever has expired. */
  load(): Promise<void>
  meetings(): readonly OutboxMeeting[]
  get(id: string): OutboxMeeting | undefined
  add(
    meeting: Pick<
      OutboxMeeting,
      'organizationId' | 'id' | 'title' | 'startedAt' | 'zeroAt' | 'capture'
    >
  ): void
  /** Numbers a line and keeps it; null when its meeting is no longer here. */
  addLine(id: string, line: Omit<TranscriptLine, 'seq' | 'capture'>): TranscriptLine | null
  addSpeaker(id: string, speaker: SpeakerLabel): void
  /** Forgets lines Sim has. */
  dropLines(id: string, seqs: readonly number[]): void
  /** Forgets lines Sim will never take, and who spoke them. */
  discardLines(id: string, seqs: readonly number[]): void
  /** Forgets labels as they were sent; one learned for the same line meanwhile stays. */
  dropSpeakers(id: string, speakers: readonly SpeakerLabel[]): void
  /** Gives lines new numbers, because Sim already holds others under theirs: old to new. */
  renumber(id: string, seqs: readonly number[]): Map<number, number>
  setStage(id: string, stage: Exclude<Stage, 'recording'>): void
  resume(id: string, capture: number): void
  remove(id: string): void
  dropExpired(): void
  /** Waits until everything so far is on disk, or could not be. */
  saved(): Promise<void>
  /** Ends all writing, so the file can be deleted for good. */
  close(): Promise<void>
}

function isTrack(value: unknown): value is TranscriptLine['track'] {
  return value === 'me' || value === 'others'
}

function parseLine(value: unknown): UnsentLine | null {
  if (
    !isRecordLike(value) ||
    !Number.isInteger(value.seq) ||
    !Number.isInteger(value.capture) ||
    (value.kind !== 'speech' && value.kind !== 'gap') ||
    !isTrack(value.track) ||
    typeof value.text !== 'string' ||
    typeof value.startMs !== 'number' ||
    typeof value.endMs !== 'number' ||
    typeof value.heardAt !== 'number'
  ) {
    return null
  }
  const { kind, track, text, startMs, endMs, heardAt } = value
  return {
    seq: Number(value.seq),
    capture: Number(value.capture),
    kind,
    track,
    text,
    startMs,
    endMs,
    heardAt,
  }
}

function parseSpeaker(value: unknown): SpeakerLabel | null {
  return isRecordLike(value) && Number.isInteger(value.seq) && typeof value.label === 'string'
    ? { seq: Number(value.seq), label: value.label }
    : null
}

const STAGES: readonly Stage[] = ['recording', 'stopping', 'ended', 'stopped']

function parseMeeting(value: unknown): OutboxMeeting | null {
  if (
    !isRecordLike(value) ||
    typeof value.organizationId !== 'string' ||
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.startedAt !== 'string' ||
    typeof value.zeroAt !== 'number' ||
    !Number.isInteger(value.capture) ||
    !Number.isInteger(value.nextSeq) ||
    !Array.isArray(value.lines)
  ) {
    return null
  }
  const stage = STAGES.find((known) => known === value.stage)
  if (!stage) return null
  const { organizationId, id, title, startedAt, zeroAt } = value
  return {
    organizationId,
    id,
    title,
    startedAt,
    zeroAt,
    capture: Number(value.capture),
    nextSeq: Number(value.nextSeq),
    // A recording does not outlive the app: one still marked so was cut off by a crash or a quit.
    stage: stage === 'recording' ? 'stopping' : stage,
    stoppedAt: typeof value.stoppedAt === 'number' ? value.stoppedAt : null,
    lines: value.lines.map(parseLine).filter((line) => line !== null),
    speakers: toArray(value.speakers)
      .map(parseSpeaker)
      .filter((speaker) => speaker !== null),
  }
}

function without<T extends { seq: number }>(entries: readonly T[], seqs: readonly number[]): T[] {
  const dropped = new Set(seqs)
  return entries.filter(({ seq }) => !dropped.has(seq))
}

export function createMeetingOutbox(
  filePath: string,
  encryption: EncryptionProvider = safeStorage
): MeetingOutbox {
  let meetings: OutboxMeeting[] = []
  let writing: Promise<void> | null = null
  let changed = false
  let closed = false

  function encryptionAvailable(): boolean {
    try {
      return encryption.isEncryptionAvailable()
    } catch {
      return false
    }
  }

  async function write(): Promise<void> {
    if (meetings.length === 0) return removeFileIfPresent(filePath)
    const ciphertext = encryption
      .encryptString(JSON.stringify({ version: VERSION, meetings }))
      .toString('base64')
    await writeJsonFileAtomically(filePath, { version: VERSION, ciphertext })
  }

  async function writeUntilCurrent(): Promise<void> {
    while (changed && !closed) {
      changed = false
      try {
        await write()
      } catch (error) {
        logger.error('Could not save unsent meeting lines', { error: getErrorMessage(error) })
      }
    }
    writing = null
  }

  /** One write at a time, and one more when something changed during it. */
  function save(): void {
    if (closed || !encryptionAvailable()) return
    changed = true
    writing ??= writeUntilCurrent()
  }

  function update(id: string, change: (meeting: OutboxMeeting) => void): void {
    const meeting = meetings.find((candidate) => candidate.id === id)
    if (!meeting) return
    change(meeting)
    save()
  }

  function dropExpired(): void {
    const now = Date.now()
    for (const meeting of meetings) {
      meeting.lines = meeting.lines.filter((line) => now - line.heardAt < UNSENT_LINE_LIFETIME_MS)
    }
    meetings = meetings.filter(
      ({ stage, stoppedAt }) =>
        stage !== 'stopped' || (stoppedAt !== null && now - stoppedAt < RESUME_WINDOW_MS)
    )
    save()
  }

  async function read(): Promise<OutboxMeeting[]> {
    if (!encryptionAvailable()) return []
    try {
      const envelope: unknown = JSON.parse(
        (await readFileWithinLimit(filePath, MAX_FILE_BYTES)).toString('utf8')
      )
      if (
        !isRecordLike(envelope) ||
        envelope.version !== VERSION ||
        typeof envelope.ciphertext !== 'string'
      ) {
        return []
      }
      const payload: unknown = JSON.parse(
        encryption.decryptString(Buffer.from(envelope.ciphertext, 'base64'))
      )
      if (!isRecordLike(payload) || !Array.isArray(payload.meetings)) return []
      return payload.meetings.map(parseMeeting).filter((meeting) => meeting !== null)
    } catch (error) {
      if (!isRecordLike(error) || error.code !== 'ENOENT') {
        logger.error('Could not read unsent meeting lines', { error: getErrorMessage(error) })
      }
      return []
    }
  }

  return {
    async load() {
      meetings = await read()
      dropExpired()
    },
    meetings: () => meetings,
    get: (id) => meetings.find((meeting) => meeting.id === id),
    add(meeting) {
      meetings.push({
        ...meeting,
        nextSeq: 0,
        stage: 'recording',
        stoppedAt: null,
        lines: [],
        speakers: [],
      })
      save()
    },
    addLine(id, line) {
      let added: TranscriptLine | null = null
      update(id, (meeting) => {
        added = { seq: meeting.nextSeq++, capture: meeting.capture, ...line }
        meeting.lines.push({ ...added, heardAt: Date.now() })
      })
      return added
    },
    addSpeaker(id, speaker) {
      update(id, (meeting) => {
        meeting.speakers = [...without(meeting.speakers, [speaker.seq]), speaker]
      })
    },
    dropLines(id, seqs) {
      update(id, (meeting) => {
        meeting.lines = without(meeting.lines, seqs)
      })
    },
    discardLines(id, seqs) {
      update(id, (meeting) => {
        meeting.lines = without(meeting.lines, seqs)
        meeting.speakers = without(meeting.speakers, seqs)
      })
    },
    dropSpeakers(id, speakers) {
      const sent = new Map(speakers.map(({ seq, label }) => [seq, label]))
      update(id, (meeting) => {
        meeting.speakers = meeting.speakers.filter(({ seq, label }) => sent.get(seq) !== label)
      })
    },
    renumber(id, seqs) {
      const renumbered = new Map<number, number>()
      if (seqs.length === 0) return renumbered
      update(id, (meeting) => {
        for (const seq of seqs) renumbered.set(seq, meeting.nextSeq++)
        const current = <T extends { seq: number }>(entry: T): T => ({
          ...entry,
          seq: renumbered.get(entry.seq) ?? entry.seq,
        })
        meeting.lines = meeting.lines.map(current)
        meeting.speakers = meeting.speakers.map(current)
      })
      return renumbered
    },
    setStage(id, stage) {
      update(id, (meeting) => {
        meeting.stage = stage
        meeting.stoppedAt = stage === 'stopped' ? Date.now() : null
      })
    },
    resume(id, capture) {
      update(id, (meeting) => {
        meeting.stage = 'recording'
        meeting.stoppedAt = null
        meeting.capture = capture
      })
    },
    remove(id) {
      meetings = meetings.filter((meeting) => meeting.id !== id)
      save()
    },
    dropExpired,
    async saved() {
      await writing
    },
    async close() {
      closed = true
      meetings = []
      await writing
    },
  }
}
