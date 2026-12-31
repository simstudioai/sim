/**
 * The meetings this Mac still owes Sim something for: lines Sim has not stored, or a Stop it has
 * not heard. One file per account, encrypted with Electron safeStorage and written atomically;
 * without OS encryption it lives in memory only. It holds text, never sound.
 */
import { rename } from 'node:fs/promises'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toArray } from '@sim/utils/object'
import { safeStorage } from 'electron'
import {
  readFileWithinLimit,
  removeFileIfPresent,
  writeJsonFileAtomically,
} from '@/main/atomic-json-file'
import type {
  MeetingTarget,
  SpeakerLabel,
  SpeakerName,
  SpeakerTurn,
  TranscriptLine,
} from '@/main/meetings/client'

const logger = createLogger('MeetingOutbox')

const VERSION = 1
/** Far above the text of several offline meetings. */
const MAX_FILE_BYTES = 64 * 1024 * 1024
export const UNSENT_LINE_LIFETIME_MS = 7 * 24 * 60 * 60_000
/** How soon a save that failed is tried again. */
const SAVE_RETRY_MS = 10_000
/** The highest number Sim takes for a speaker. */
const MAX_SPEAKER = 999
/** Who the meeting app showed speaking, unsent, for one meeting: as many as Sim keeps of it. */
const MAX_SPEAKER_TURNS = 21_600

/**
 * - `recording`: being recorded now, or when the app last ran.
 * - `stopping`: lines are sent, then Stop.
 * - `ended`: Sim already ended it; lines are sent, and nothing after.
 */
type Stage = 'recording' | 'stopping' | 'ended'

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
  nextSpeaker: number
  stage: Stage
  lines: UnsentLine[]
  /** Speakers learned since their lines were heard. */
  speakers: SpeakerLabel[]
  /** What speakers turned out to be called, the latest for each label. */
  speakerNames: SpeakerName[]
  /** Who the meeting app showed speaking, unsent. */
  speakerTurns: SpeakerTurn[]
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
  /** Keeps a meeting being recorded, going on from its last numbers if it was before. */
  add(
    meeting: Omit<
      OutboxMeeting,
      'nextSeq' | 'nextSpeaker' | 'stage' | 'lines' | 'speakers' | 'speakerNames' | 'speakerTurns'
    > &
      Partial<Pick<OutboxMeeting, 'nextSeq' | 'nextSpeaker'>>
  ): void
  /** Numbers a line and keeps it; null when its meeting is no longer here. */
  addLine(
    id: string,
    line: Pick<TranscriptLine, 'kind' | 'track' | 'text' | 'startMs' | 'endMs'>
  ): TranscriptLine | null
  /** A number for someone new, or null when there are no more. */
  numberSpeaker(id: string): number | null
  addSpeaker(id: string, speaker: SpeakerLabel): void
  /** Keeps what a speaker is called, in place of what it was called before. */
  addSpeakerName(id: string, name: SpeakerName): void
  /** Keeps who the meeting app showed speaking, as long as there is room. */
  addSpeakerTurns(id: string, turns: readonly SpeakerTurn[]): void
  /** Forgets lines Sim has. */
  dropLines(id: string, seqs: readonly number[]): void
  /** Forgets lines Sim will never take, and who spoke them. */
  discardLines(id: string, seqs: readonly number[]): void
  /** Forgets labels as they were sent; one learned for the same line meanwhile stays. */
  dropSpeakers(id: string, speakers: readonly SpeakerLabel[]): void
  /** Forgets names as they were sent; one learned for the same label meanwhile stays. */
  dropSpeakerNames(id: string, names: readonly SpeakerName[]): void
  /** Forgets turns as they were sent. */
  dropSpeakerTurns(id: string, turns: readonly SpeakerTurn[]): void
  /** Gives lines new numbers, because Sim already holds others under theirs: old to new. */
  renumber(id: string, seqs: readonly number[]): Map<number, number>
  setStage(id: string, stage: Exclude<Stage, 'recording'>): void
  remove(id: string): void
  dropExpired(): void
  /** Waits until everything so far is on disk, or could not be. */
  saved(): Promise<void>
  /** Whether the last save failed, which is tried again until one does not. */
  cannotSave(): boolean
  /** Ends all writing, so the file can be deleted for good. */
  close(): Promise<void>
}

function isTrack(value: unknown): value is TranscriptLine['track'] {
  return value === 'me' || value === 'others'
}

function parseLine(value: unknown): UnsentLine {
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
    throw new Error('Not a line')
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

function parseSpeaker(value: unknown): SpeakerLabel {
  if (!isRecordLike(value) || !Number.isInteger(value.seq) || typeof value.label !== 'string') {
    throw new Error('Not a speaker')
  }
  return { seq: Number(value.seq), label: value.label }
}

function parseSpeakerName(value: unknown): SpeakerName {
  if (!isRecordLike(value) || typeof value.label !== 'string' || typeof value.name !== 'string') {
    throw new Error('Not a speaker name')
  }
  return { label: value.label, name: value.name }
}

function parseSpeakerTurn(value: unknown): SpeakerTurn {
  if (
    !isRecordLike(value) ||
    (value.kind !== 'speaking' && value.kind !== 'roster') ||
    typeof value.name !== 'string' ||
    typeof value.startMs !== 'number' ||
    typeof value.endMs !== 'number'
  ) {
    throw new Error('Not a speaker turn')
  }
  return { kind: value.kind, name: value.name, startMs: value.startMs, endMs: value.endMs }
}

const STAGES: readonly Stage[] = ['recording', 'stopping', 'ended']

function parseMeeting(value: unknown): OutboxMeeting {
  if (
    !isRecordLike(value) ||
    typeof value.organizationId !== 'string' ||
    typeof value.id !== 'string' ||
    typeof value.title !== 'string' ||
    typeof value.startedAt !== 'string' ||
    typeof value.zeroAt !== 'number' ||
    !Number.isInteger(value.capture) ||
    !Number.isInteger(value.nextSeq) ||
    !Number.isInteger(value.nextSpeaker) ||
    !Array.isArray(value.lines) ||
    !Array.isArray(value.speakers)
  ) {
    throw new Error('Not a meeting')
  }
  const stage = STAGES.find((known) => known === value.stage)
  if (!stage) throw new Error('Not a meeting')
  const { organizationId, id, title, startedAt, zeroAt } = value
  return {
    organizationId,
    id,
    title,
    startedAt,
    zeroAt,
    capture: Number(value.capture),
    nextSeq: Number(value.nextSeq),
    nextSpeaker: Number(value.nextSpeaker),
    // A recording does not outlive the app: one still marked so was cut off by a crash or a quit.
    stage: stage === 'recording' ? 'stopping' : stage,
    lines: value.lines.map(parseLine),
    speakers: value.speakers.map(parseSpeaker),
    // Absent from what was saved before speakers had names.
    speakerNames: Array.isArray(value.speakerNames) ? value.speakerNames.map(parseSpeakerName) : [],
    // Absent from what was saved before the meeting app named speakers.
    speakerTurns: Array.isArray(value.speakerTurns) ? value.speakerTurns.map(parseSpeakerTurn) : [],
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
  let failing = false
  let retry: ReturnType<typeof setTimeout> | null = null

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
    // Larger than that, it could not be read back.
    if (ciphertext.length >= MAX_FILE_BYTES) throw new Error('Too much is unsent to be saved')
    await writeJsonFileAtomically(filePath, { version: VERSION, ciphertext })
  }

  async function writeUntilCurrent(): Promise<void> {
    while (changed && !closed) {
      changed = false
      try {
        await write()
        failing = false
      } catch (error) {
        logger.error('Could not save unsent meeting lines', { error: getErrorMessage(error) })
        failing = true
        changed = true
        retry ??= setTimeout(() => {
          retry = null
          save()
        }, SAVE_RETRY_MS)
        break
      }
    }
    writing = null
  }

  /** One write at a time, and one more when something changed during it. */
  function save(): void {
    if (closed) return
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
      const kept: UnsentLine[] = []
      const expired: number[] = []
      for (const line of meeting.lines) {
        if (now - line.heardAt < UNSENT_LINE_LIFETIME_MS) kept.push(line)
        else expired.push(line.seq)
      }
      if (expired.length === 0) continue
      meeting.lines = kept
      meeting.speakers = without(meeting.speakers, expired)
      save()
    }
  }

  /** Reads the file as it stands; throws when it is there but cannot be read whole. */
  async function read(): Promise<OutboxMeeting[]> {
    const raw = await readFileWithinLimit(filePath, MAX_FILE_BYTES)
    const envelope: unknown = JSON.parse(raw.toString('utf8'))
    if (!isRecordLike(envelope) || envelope.version !== VERSION) {
      throw new Error('Not an outbox of this version')
    }
    const payload: unknown = JSON.parse(
      encryption.decryptString(Buffer.from(String(envelope.ciphertext), 'base64'))
    )
    if (!isRecordLike(payload)) throw new Error('Not an outbox')
    return toArray(payload.meetings).map(parseMeeting)
  }

  /**
   * Sets aside a file that cannot be read, so that writing a new one does not destroy what may be
   * someone's only copy. Like any other here, it is deleted a week after it was last written.
   */
  async function setAside(): Promise<void> {
    try {
      await rename(filePath, `${filePath}.${Date.now()}.unreadable`)
    } catch (error) {
      logger.error('Unsent meeting lines are kept in memory only', {
        error: getErrorMessage(error),
      })
      closed = true
      failing = true
    }
  }

  return {
    async load() {
      // With no keychain nothing can be read, and what is written must not replace it.
      if (!encryptionAvailable()) {
        closed = true
        return
      }
      try {
        meetings = await read()
      } catch (error) {
        if (isRecordLike(error) && error.code === 'ENOENT') return
        logger.error('Could not read unsent meeting lines', { error: getErrorMessage(error) })
        await setAside()
        return
      }
      dropExpired()
    },
    meetings: () => meetings,
    get: (id) => meetings.find((meeting) => meeting.id === id),
    add(meeting) {
      meetings.push({
        nextSeq: 0,
        nextSpeaker: 1,
        ...meeting,
        stage: 'recording',
        lines: [],
        speakers: [],
        speakerNames: [],
        speakerTurns: [],
      })
      save()
    },
    addLine(id, line) {
      let added: TranscriptLine | null = null
      update(id, (meeting) => {
        // Only what was heard: its number and capture are this Mac's to give.
        const { kind, track, text, startMs, endMs } = line
        added = {
          seq: meeting.nextSeq++,
          capture: meeting.capture,
          kind,
          track,
          text,
          startMs,
          endMs,
        }
        meeting.lines.push({ ...added, heardAt: Date.now() })
      })
      return added
    },
    numberSpeaker(id) {
      let number: number | null = null
      update(id, (meeting) => {
        if (meeting.nextSpeaker <= MAX_SPEAKER) number = meeting.nextSpeaker++
      })
      return number
    },
    addSpeaker(id, speaker) {
      update(id, (meeting) => {
        meeting.speakers = [...without(meeting.speakers, [speaker.seq]), speaker]
      })
    },
    addSpeakerName(id, name) {
      update(id, (meeting) => {
        meeting.speakerNames = [
          ...meeting.speakerNames.filter(({ label }) => label !== name.label),
          name,
        ]
      })
    },
    addSpeakerTurns(id, turns) {
      update(id, (meeting) => {
        const room = MAX_SPEAKER_TURNS - meeting.speakerTurns.length
        if (room > 0) meeting.speakerTurns = [...meeting.speakerTurns, ...turns.slice(0, room)]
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
    dropSpeakerNames(id, names) {
      const sent = new Map(names.map(({ label, name }) => [label, name]))
      update(id, (meeting) => {
        meeting.speakerNames = meeting.speakerNames.filter(
          ({ label, name }) => sent.get(label) !== name
        )
      })
    },
    dropSpeakerTurns(id, turns) {
      const sent = new Set(turns)
      update(id, (meeting) => {
        meeting.speakerTurns = meeting.speakerTurns.filter((turn) => !sent.has(turn))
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
    cannotSave: () => failing,
    async close() {
      closed = true
      if (retry) clearTimeout(retry)
      meetings = []
      await writing
    },
  }
}
