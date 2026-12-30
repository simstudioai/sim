import { db } from '@sim/db'
import {
  meeting,
  type MeetingCallSurface,
  meetingPassage,
  meetingSegment,
  meetingShare,
  meetingSpeaker,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage, getPostgresConstraintName } from '@sim/utils/errors'
import { and, eq, inArray, isNull, lt, max, ne, sql } from 'drizzle-orm'
import { isEqual, partition } from 'es-toolkit'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  holdMembership,
  type MeetingActor,
  type MeetingReader,
  ownedMeetings,
  transcriptUnavailable,
} from '@/lib/meetings/access'
import {
  MEETING_BILLING_INTERVAL_MS,
  MEETING_HEARTBEAT_MAX_MS,
  MEETING_LINE_OVERHEAD_BYTES,
  MEETING_MAX_DURATION_MS,
  MEETING_PASSAGE_LINES,
  MEETING_RESUME_WINDOW_MS,
  MEETING_STALE_AFTER_MS,
  MEETING_TRANSCRIPT_MAX_BYTES,
} from '@/lib/meetings/constants'
import { MeetingConflictError, MeetingGoneError, MeetingNotFoundError } from '@/lib/meetings/errors'
import { REFINE_BACKSTOP_MS } from '@/lib/meetings/refine/constants'
import {
  type DeclaredAudio,
  holdSummaryForAudio,
  type PendingUpload,
  pendingUploads,
} from '@/lib/meetings/refine/schedule'
import { assignAppNames, holdNaming, storeSpeakerTurns } from '@/lib/meetings/speaker-turns'
import { type SpeakerName, storeInferredNames } from '@/lib/meetings/speakers'
import { requestSummary, summarizeLateLines } from '@/lib/meetings/summary/request'
import { automaticTitle } from '@/lib/meetings/title'
import { queueMeetingUsage } from '@/lib/meetings/usage'
import type { SpeakerTurn } from '@/lib/meetings/voice-names'
import { currentRealtimeSpeechModel } from '@/lib/speech/realtime'

const logger = createLogger('MeetingRecording')

/** A recording this long that heard nothing is likely one whose Mac could not hear the meeting. */
const SILENT_RECORDING_MS = 60_000

const ACTIVE_STATUSES = ['recording', 'paused'] as const
/** Far more recordings than go silent in the minute between sweeps. */
const WATCHDOG_BATCH_SIZE = 100
/**
 * Just over the realtime relay's 5 s save debounce, so notes typed right before Stop reach the
 * first summary rather than throwing it away.
 */
export const NOTES_SAVED_AFTER_MS = 6_000
type ActiveStatus = (typeof ACTIVE_STATUSES)[number]

const recordingColumns = {
  id: meeting.id,
  ownerUserId: meeting.ownerUserId,
  organizationId: meeting.organizationId,
  title: meeting.title,
  status: meeting.status,
  capture: meeting.capture,
  startedAt: meeting.startedAt,
  endedAt: meeting.endedAt,
  endedBy: meeting.endedBy,
  lastHeartbeatAt: meeting.lastHeartbeatAt,
  recordedMs: meeting.recordedMs,
  billedMs: meeting.billedMs,
  transcriptFullAtMs: meeting.transcriptFullAtMs,
  recorderDeviceId: meeting.recorderDeviceId,
  sttModel: meeting.sttModel,
  deletedAt: meeting.deletedAt,
  callNoticePostedAt: meeting.callNoticePostedAt,
} as const

export type Recording = Pick<typeof meeting.$inferSelect, keyof typeof recordingColumns>
type EndedBy = NonNullable<Recording['endedBy']>

export interface TranscriptLine {
  seq: number
  capture: number
  kind: 'speech' | 'gap'
  track: 'me' | 'others'
  text: string
  startMs: number
  endMs: number
}

export interface LineSpeaker {
  seq: number
  label: string
}

interface AppendResult {
  accepted: number[]
  reused: number[]
}

interface StoredLines extends AppendResult {
  /** How many were not stored already. */
  added: number
}

/** What a meeting still allows once its capture has ended, by who ended it. */
const AFTER_END: Record<
  EndedBy,
  {
    /** The lines it still takes from the recorder. */
    lines: 'all' | 'until_end' | 'none'
    /** Whether its Mac coming back means it was recording all along. */
    reopens: boolean
    /** Whether it can be resumed. */
    resumes: boolean
    /** What its recorder is told. */
    reason: 'stopped' | 'stopped_elsewhere'
  }
> = {
  owner: { lines: 'none', reopens: false, resumes: true, reason: 'stopped' },
  watchdog: { lines: 'all', reopens: true, resumes: true, reason: 'stopped' },
  takeover: { lines: 'until_end', reopens: false, resumes: false, reason: 'stopped_elsewhere' },
  access_lost: { lines: 'none', reopens: false, resumes: false, reason: 'stopped' },
}

export function isActive(row: Pick<Recording, 'status'>): boolean {
  return ACTIVE_STATUSES.some((status) => status === row.status)
}

/** When a recording's recorder was last heard from. */
function lastHeartbeatMs(row: Recording): number {
  if (row.lastHeartbeatAt === null) throw new Error('A recorded meeting always has a heartbeat')
  return row.lastHeartbeatAt.getTime()
}

/** The model a recording is transcribed with. */
function speechModel(row: Recording): string {
  if (row.sttModel === null) throw new Error('A recorded meeting always has a speech model')
  return row.sttModel
}

function isStale(row: Recording, now: Date): boolean {
  return now.getTime() - lastHeartbeatMs(row) > MEETING_STALE_AFTER_MS
}

/** When a meeting reaches the longest one may be. */
function latestEnd(row: Recording): number {
  return row.startedAt.getTime() + MEETING_MAX_DURATION_MS
}

function isSpent(row: Recording, now: Date): boolean {
  return now.getTime() > latestEnd(row)
}

function ended(row: Pick<Recording, 'endedBy'>): MeetingConflictError {
  const reason = row.endedBy ? AFTER_END[row.endedBy].reason : 'stopped'
  return new MeetingConflictError(
    reason,
    reason === 'stopped_elsewhere'
      ? 'This meeting was stopped on another Mac'
      : 'This recording has ended'
  )
}

function recordingElsewhere(active?: MeetingConflictError['activeMeeting']): MeetingConflictError {
  return new MeetingConflictError(
    'recording_elsewhere',
    'You are already recording a meeting',
    active
  )
}

/**
 * The owner's meeting, locked until commit: `share` for uploads, which may overlap each other,
 * and `update` for anything that changes whether the meeting is recording. An imported meeting was
 * never a recording, so the recorder does not find it.
 */
async function lockOwnMeeting(
  tx: DbTransaction,
  actor: MeetingActor,
  meetingId: string,
  strength: 'share' | 'update'
): Promise<Recording> {
  const [row] = await tx
    .select(recordingColumns)
    .from(meeting)
    .where(and(eq(meeting.id, meetingId), ownedMeetings(actor), isNull(meeting.importSource)))
    .for(strength)
  if (!row) throw new MeetingNotFoundError()
  if (row.deletedAt) throw new MeetingGoneError()
  return row
}

/** Refuses a message from before the meeting was resumed. */
function requireCurrentCapture(row: Recording, capture: number): void {
  if (row.capture === capture) return
  throw isActive(row)
    ? new MeetingConflictError('superseded', 'This meeting has since been resumed')
    : ended(row)
}

/**
 * Lets the owner's meeting be transcribed, and tells for how long it may be. Refused unless it is
 * recording now: a paused one hears nothing, and its time is not counted. One that a heartbeat can
 * still bring back is refused for now rather than for good. The time recorded so far is billed at
 * the price of the model that heard it, which the new session may not be.
 */
export async function admitSpeech(
  reader: MeetingReader,
  input: { meetingId: string; capture: number }
): Promise<{ remainingMs: number; sttModel: string }> {
  return db.transaction(async (tx) => {
    const row = await lockOwnMeeting(tx, reader, input.meetingId, 'update')
    if (await isTranscriptExpired(tx, reader, row.id)) throw new MeetingGoneError()
    requireCurrentCapture(row, input.capture)
    const remainingMs = latestEnd(row) - Date.now()
    if (remainingMs <= 0) throw ended(row)
    if (row.status !== 'recording') {
      throw isActive(row) || (await reopens(tx, row))
        ? new MeetingConflictError('not_recording', 'This meeting is not recording right now')
        : ended(row)
    }
    await billSoFar(tx, row)
    return { remainingMs, sttModel: speechModel(row) }
  })
}

/**
 * Names the model a meeting's session runs on, once that session opened: time from here on is
 * billed at that model's price, and time before it was billed when speech was admitted. Only
 * from the model that admission read, so a session that opened late never overwrites the choice
 * of one admitted after it.
 */
export async function recordSpeechModel(
  meetingId: string,
  change: { from: string; to: string }
): Promise<void> {
  if (change.from === change.to) return
  await db
    .update(meeting)
    .set({ sttModel: change.to })
    .where(and(eq(meeting.id, meetingId), eq(meeting.sttModel, change.from)))
}

async function isTranscriptExpired(
  tx: DbTransaction,
  reader: MeetingReader,
  meetingId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ unavailable: transcriptUnavailable(reader) })
    .from(meeting)
    .where(eq(meeting.id, meetingId))
  return row?.unavailable === 'retention'
}

async function isShared(tx: DbTransaction, meetingId: string): Promise<boolean> {
  const [share] = await tx
    .select({ userId: meetingShare.userId })
    .from(meetingShare)
    .where(eq(meetingShare.meetingId, meetingId))
    .limit(1)
  return share !== undefined
}

/** Whether a heartbeat brings an ended meeting back: its Mac was offline, and it is still unshared. */
async function reopens(tx: DbTransaction, row: Recording): Promise<boolean> {
  return row.endedBy !== null && AFTER_END[row.endedBy].reopens && !(await isShared(tx, row.id))
}

/** Whether a meeting that ended may go on, if the Mac that recorded it asks. */
async function mayResume(tx: DbTransaction, row: Recording, now: Date): Promise<boolean> {
  return (
    row.endedBy !== null &&
    AFTER_END[row.endedBy].resumes &&
    row.endedAt !== null &&
    now.getTime() - row.endedAt.getTime() < MEETING_RESUME_WINDOW_MS &&
    !isSpent(row, now) &&
    !(await isShared(tx, row.id))
  )
}

/** The last sign of a recording: its last line, or its Mac's last heartbeat if that came later. */
async function lastActivityAt(tx: DbTransaction, row: Recording): Promise<Date> {
  const [last] = await tx
    .select({ endMs: max(meetingSegment.endMs) })
    .from(meetingSegment)
    .where(eq(meetingSegment.meetingId, row.id))
  return new Date(Math.max(lastHeartbeatMs(row), row.startedAt.getTime() + (last?.endMs ?? 0)))
}

/**
 * Recording time up to `now`, none of it past the longest a meeting may be. A Mac gone long enough
 * to be abandoned recorded nothing since.
 */
function recordedMsBy(row: Recording, now: Date): number {
  if (row.status !== 'recording' || isStale(row, now)) return row.recordedMs
  const until = Math.min(now.getTime(), latestEnd(row))
  const sinceHeartbeat = Math.max(until - lastHeartbeatMs(row), 0)
  return row.recordedMs + Math.min(sinceHeartbeat, MEETING_HEARTBEAT_MAX_MS)
}

/** Bills what of a locked meeting's recorded time has not been. The caller saves how far it went. */
async function billUpTo(tx: DbTransaction, row: Recording, recordedMs: number): Promise<void> {
  if (recordedMs <= row.billedMs) return
  await queueMeetingUsage(tx, {
    meetingId: row.id,
    ownerUserId: row.ownerUserId,
    organizationId: row.organizationId,
    fromMs: row.billedMs,
    toMs: recordedMs,
    sttModel: speechModel(row),
  })
}

async function billSoFar(tx: DbTransaction, row: Recording): Promise<void> {
  await billUpTo(tx, row, row.recordedMs)
  await tx.update(meeting).set({ billedMs: row.recordedMs }).where(eq(meeting.id, row.id))
}

/**
 * Tells of a long recording its owner stopped without any speech transcribed, in any of its
 * captures. Only the owner's Stop comes after the Mac has sent its lines; a recording that ended
 * otherwise may still get them.
 */
async function warnIfNothingSaid(
  tx: DbTransaction,
  closed: Recording,
  refines: boolean
): Promise<void> {
  const { id, capture, recordedMs } = closed
  const [line] = await tx
    .select({ seq: meetingSegment.seq })
    .from(meetingSegment)
    .where(and(eq(meetingSegment.meetingId, id), eq(meetingSegment.kind, 'speech')))
    .limit(1)
  if (line) return
  logger.warn('A recording ended without a single line of speech', {
    meetingId: id,
    capture,
    recordedMs,
    refines,
  })
}

/**
 * Ends the current capture of a meeting the caller has locked, and leaves it waiting for its
 * summary. Recorded time not yet billed is billed now, so a capture that ends, reopens and ends
 * again is billed for each stretch once.
 */
async function endCapture(
  tx: DbTransaction,
  row: Recording,
  endedBy: EndedBy,
  now: Date,
  audio: DeclaredAudio[] = []
): Promise<Recording> {
  const recordedMs = recordedMsBy(row, now)
  await billUpTo(tx, row, recordedMs)
  const endedAt = endedBy === 'watchdog' ? await lastActivityAt(tx, row) : now
  const [closed] = await tx
    .update(meeting)
    .set({
      status: 'processing',
      endedBy,
      endedAt: endedAt < row.startedAt ? row.startedAt : endedAt,
      recordedMs,
      billedMs: recordedMs,
      updatedAt: now,
    })
    .where(eq(meeting.id, row.id))
    .returning(recordingColumns)
  // Only the owner's Stop takes no later lines, so only then can the capture's lines be replaced.
  const refines = endedBy === 'owner' && audio.length > 0 && row.transcriptFullAtMs === null
  if (endedBy === 'owner' && closed.recordedMs > SILENT_RECORDING_MS) {
    await warnIfNothingSaid(tx, closed, refines)
  }
  await assignAppNames(tx, row.id)
  const summaryRequestId = await requestSummary(tx, closed, {
    delayMs: refines ? REFINE_BACKSTOP_MS : NOTES_SAVED_AFTER_MS,
  })
  if (refines) await holdSummaryForAudio(tx, closed, summaryRequestId, audio)
  return closed
}

/** Makes way for a recording: ends the person's abandoned one, or their live one on takeover. */
async function releaseActiveRecording(
  tx: DbTransaction,
  userId: string,
  options: { deviceId: string; takeover: boolean; exceptId: string },
  now: Date
): Promise<void> {
  const [active] = await tx
    .select(recordingColumns)
    .from(meeting)
    .where(
      and(
        eq(meeting.ownerUserId, userId),
        inArray(meeting.status, ACTIVE_STATUSES),
        isNull(meeting.deletedAt),
        ne(meeting.id, options.exceptId)
      )
    )
    .for('update')
  if (!active) return
  if (!options.takeover && !isStale(active, now)) {
    throw recordingElsewhere({
      id: active.id,
      title: active.title,
      startedAt: active.startedAt,
      onThisDevice: active.recorderDeviceId === options.deviceId,
    })
  }
  await endCapture(tx, active, options.takeover ? 'takeover' : 'watchdog', now)
}

interface StartInput {
  /** Chosen by the recorder, so a start whose reply was lost can be sent again. */
  id: string
  title?: string
  timeZone: string
  deviceId: string
  takeover: boolean
  /** Where the recorder posted the organization's notice before it started, if it did. */
  callNoticePostedIn?: MeetingCallSurface
}

interface Started {
  recording: Recording
  /** This start made it, rather than one sent before. */
  isNew: boolean
}

async function tryStart(actor: MeetingActor, input: StartInput): Promise<Started> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select(recordingColumns)
      .from(meeting)
      .where(eq(meeting.id, input.id))
    if (existing) {
      const same =
        existing.ownerUserId === actor.userId &&
        existing.organizationId === actor.organizationId &&
        existing.recorderDeviceId === input.deviceId
      if (!same) throw new MeetingNotFoundError()
      if (existing.deletedAt) throw new MeetingGoneError()
      return { recording: existing, isNew: false }
    }
    await holdMembership(tx, actor)
    const now = new Date()
    await releaseActiveRecording(tx, actor.userId, { ...input, exceptId: input.id }, now)
    const [started] = await tx
      .insert(meeting)
      .values({
        id: input.id,
        ownerUserId: actor.userId,
        organizationId: actor.organizationId,
        ...(input.title
          ? { title: input.title, titleSource: 'owner' }
          : automaticTitle({ startedAt: now, timeZone: input.timeZone })),
        timeZone: input.timeZone,
        recorderDeviceId: input.deviceId,
        sttModel: currentRealtimeSpeechModel('meeting'),
        status: 'recording',
        startedAt: now,
        lastHeartbeatAt: now,
        ...(input.callNoticePostedIn && {
          callNoticePostedAt: now,
          callNoticePostedIn: input.callNoticePostedIn,
        }),
      })
      .returning(recordingColumns)
    return { recording: started, isNew: true }
  })
}

/** Lost a race that only the database could see: to the same start, or to another recording. */
function lostRace(error: unknown): boolean {
  const constraint = getPostgresConstraintName(error)
  return constraint === 'meeting_pkey' || constraint === 'meeting_one_active_recording_idx'
}

/**
 * Starts a recording. Membership is checked again under a lock, so one that ends meanwhile leaves
 * no meeting behind. Sending the same start again returns the meeting it made.
 */
export async function startRecording(actor: MeetingActor, input: StartInput): Promise<Started> {
  try {
    return await tryStart(actor, input)
  } catch (error) {
    if (!lostRace(error)) throw error
  }
  try {
    return await tryStart(actor, input)
  } catch (error) {
    throw lostRace(error) ? recordingElsewhere() : error
  }
}

/** Recording now: not paused, its Mac still heard from, and not past the longest a meeting may be. */
function isLive(row: Recording, now: Date): boolean {
  return row.status === 'recording' && !isStale(row, now) && !isSpent(row, now)
}

/** The meeting this person is recording now: one at most. */
export async function findLiveRecording(userId: string): Promise<Recording | null> {
  const [row] = await db
    .select(recordingColumns)
    .from(meeting)
    .where(
      and(
        eq(meeting.ownerUserId, userId),
        eq(meeting.status, 'recording'),
        isNull(meeting.deletedAt)
      )
    )
  return row && isLive(row, new Date()) ? row : null
}

/** Someone a meeting app showed speaking, from `startAt` to `endAt` on Sim's clock. */
export interface ShownSpeaker {
  name: string
  startAt: number
  endAt: number
}

/**
 * Keeps who a meeting app showed speaking, seen apart from the recorder, while the meeting records.
 * A meeting's time runs on from its start through every pause and resume, as its Mac's clock does,
 * so wall time alone places a turn, and one sent again lands where it did before and is kept once.
 * Under the meeting's lock, so that a pause or Stop committed first turns them away: false, with
 * nothing kept, once it no longer records.
 */
export async function appendShownSpeakers(
  actor: MeetingActor,
  input: { meetingId: string; turns: ShownSpeaker[] }
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const row = await lockOwnMeeting(tx, actor, input.meetingId, 'share')
    if (!isLive(row, new Date())) return false
    const startedAt = row.startedAt.getTime()
    const meetingMs = (at: number) => Math.min(Math.max(at - startedAt, 0), MEETING_MAX_DURATION_MS)
    const turns = input.turns.flatMap(({ name, startAt, endAt }) => {
      const startMs = meetingMs(startAt)
      const endMs = meetingMs(endAt)
      return endMs > startMs ? [{ kind: 'speaking' as const, name, startMs, endMs }] : []
    })
    if (turns.length > 0) {
      await holdNaming(tx, row.id)
      await storeSpeakerTurns(tx, row.id, turns)
      await assignAppNames(tx, row.id)
    }
    return true
  })
}

/**
 * Whether a meeting takes this line. Lines keep the capture they were heard in, so a resumed
 * meeting still takes what its Mac was holding from before: after a crash that speech is nowhere
 * else.
 */
function takesLine(row: Recording, line: TranscriptLine): boolean {
  if (line.capture > row.capture) return false
  if (isActive(row)) return true
  if (!row.endedBy) return false
  switch (AFTER_END[row.endedBy].lines) {
    case 'all':
      return true
    case 'until_end':
      return row.endedAt !== null && row.startedAt.getTime() + line.startMs <= row.endedAt.getTime()
    case 'none':
      return false
  }
}

/**
 * Stores lines, telling the numbers now safe to discard from those already holding a different
 * line, so a recorder that lost its count never drops what was not stored.
 */
async function storeLines(
  tx: DbTransaction,
  meetingId: string,
  lines: TranscriptLine[]
): Promise<StoredLines> {
  const inserted = await tx
    .insert(meetingSegment)
    .values(lines.map((line) => ({ meetingId, ...line })))
    .onConflictDoNothing()
    .returning({ seq: meetingSegment.seq })
  if (inserted.length === lines.length)
    return { accepted: inserted.map((row) => row.seq), reused: [], added: inserted.length }

  const held = await tx
    .select({
      seq: meetingSegment.seq,
      capture: meetingSegment.capture,
      kind: meetingSegment.kind,
      track: meetingSegment.track,
      text: meetingSegment.text,
      startMs: meetingSegment.startMs,
      endMs: meetingSegment.endMs,
    })
    .from(meetingSegment)
    .where(
      and(
        eq(meetingSegment.meetingId, meetingId),
        inArray(
          meetingSegment.seq,
          lines.map((line) => line.seq)
        )
      )
    )
  const bySeq = new Map(held.map((row) => [row.seq, row]))
  const isStored = (line: TranscriptLine) => isEqual(bySeq.get(line.seq), line)
  const accepted = lines.filter(isStored).map((line) => line.seq)
  const reused = lines.filter((line) => !isStored(line)).map((line) => line.seq)
  if (reused.length > 0)
    logger.error('Recorder reused transcript line numbers', { meetingId, reused: reused.length })
  return { accepted, reused, added: inserted.length }
}

/**
 * Splits a batch where the transcript would pass its size limit. Uploads of one meeting take
 * turns here, so together they cannot pass it either. Only a number not yet taken needs room.
 */
async function splitAtLimit(
  tx: DbTransaction,
  { id: meetingId, transcriptFullAtMs }: Recording,
  lines: TranscriptLine[]
): Promise<{ kept: TranscriptLine[]; dropped: TranscriptLine[] }> {
  if (lines.length === 0) return { kept: [], dropped: [] }
  if (transcriptFullAtMs !== null) return { kept: [], dropped: lines }
  await acquireAdvisoryXactLock(tx, 'meeting_upload', `meeting-upload:${meetingId}`)
  const ofBatch = inArray(
    meetingSegment.seq,
    lines.map((line) => line.seq)
  )
  const [held] = await tx
    .select({
      bytes: sql<number>`coalesce(sum(octet_length(${meetingSegment.text}) + ${MEETING_LINE_OVERHEAD_BYTES}), 0)::int`,
      taken: sql<
        number[]
      >`coalesce(json_agg(${meetingSegment.seq}) FILTER (WHERE ${ofBatch}), '[]')`,
    })
    .from(meetingSegment)
    .where(eq(meetingSegment.meetingId, meetingId))
  const taken = new Set(held?.taken)
  let room = MEETING_TRANSCRIPT_MAX_BYTES - (held?.bytes ?? 0)
  const [kept, dropped] = partition(lines, (line) => {
    if (taken.has(line.seq)) return true
    room -= Buffer.byteLength(line.text) + MEETING_LINE_OVERHEAD_BYTES
    return room >= 0
  })
  return { kept, dropped }
}

/** Says on the meeting, held alone, where its transcript ends: at the first line dropped. */
async function markTranscriptFull(
  tx: DbTransaction,
  meetingId: string,
  dropped: TranscriptLine[]
): Promise<void> {
  await tx
    .update(meeting)
    .set({ transcriptFullAtMs: Math.min(...dropped.map((line) => line.startMs)) })
    .where(eq(meeting.id, meetingId))
  logger.warn('Transcript is full', { meetingId })
}

/** Rebuilds the search passages new lines belong to, in the turn {@link splitAtLimit} gave them. */
async function indexPassages(
  tx: DbTransaction,
  meetingId: string,
  lines: Pick<TranscriptLine, 'seq'>[]
): Promise<void> {
  await indexPassageNumbers(tx, meetingId, [
    ...new Set(lines.map(({ seq }) => Math.floor(seq / MEETING_PASSAGE_LINES))),
  ])
}

/** Rebuilds these search passages from the lines they hold now. */
export async function indexPassageNumbers(
  tx: DbTransaction,
  meetingId: string,
  passages: number[]
): Promise<void> {
  for (const passage of passages) {
    const first = passage * MEETING_PASSAGE_LINES
    const search = sql<string>`(
      SELECT coalesce(strip(to_tsvector('simple', string_agg(text, ' '))), ''::tsvector)
      FROM ${meetingSegment}
      WHERE meeting_id = ${meetingId} AND seq >= ${first} AND seq < ${first + MEETING_PASSAGE_LINES}
    )`
    await tx
      .insert(meetingPassage)
      .values({ meetingId, passage, search })
      .onConflictDoUpdate({
        target: [meetingPassage.meetingId, meetingPassage.passage],
        set: { search: sql`excluded.search` },
      })
  }
}

/** Whether a meeting still takes anything from its recorder. */
function takesUploads(row: Recording): boolean {
  return isActive(row) || (row.endedBy !== null && AFTER_END[row.endedBy].lines !== 'none')
}

/** Names the speakers of lines already stored; a number holding no line of theirs is ignored. */
async function labelSpeakers(
  tx: DbTransaction,
  meetingId: string,
  speakers: LineSpeaker[]
): Promise<void> {
  const labels = JSON.stringify(Object.fromEntries(speakers.map(({ seq, label }) => [seq, label])))
  await tx
    .update(meetingSegment)
    .set({ speakerLabel: sql`speaker.label` })
    .from(sql`jsonb_each_text(${labels}::jsonb) AS speaker(seq, label)`)
    .where(
      and(
        eq(meetingSegment.meetingId, meetingId),
        eq(meetingSegment.track, 'others'),
        sql`${meetingSegment.seq} = speaker.seq::integer`,
        sql`${meetingSegment.speakerLabel} IS DISTINCT FROM speaker.label`
      )
    )
}

interface AppendInput {
  meetingId: string
  lines: TranscriptLine[]
  speakers?: LineSpeaker[]
  speakerNames?: SpeakerName[]
  speakerTurns?: SpeakerTurn[]
}

/**
 * Uploads overlap while a meeting is recording, so they share its lock, under which it cannot end.
 * What writes to the meeting takes the lock alone, because two uploads sharing it would each wait
 * for the other to let go: lines for one that has ended may put it back to be summarized, and those
 * that fill a transcript end it. Null, with nothing stored, when that is the one needed.
 */
async function tryAppend(
  reader: MeetingReader,
  input: AppendInput,
  strength: 'share' | 'update'
): Promise<AppendResult | null> {
  return db.transaction(async (tx) => {
    const row = await lockOwnMeeting(tx, reader, input.meetingId, strength)
    if (strength === 'share' && !isActive(row)) return null
    if (await isTranscriptExpired(tx, reader, row.id)) throw new MeetingGoneError()
    const lines = input.lines.filter((line) => takesLine(row, line))
    const refused = input.lines.length > 0 ? lines.length === 0 : !takesUploads(row)
    if (refused) throw ended(row)
    const { kept, dropped } = await splitAtLimit(tx, row, lines)
    const fills = dropped.length > 0 && row.transcriptFullAtMs === null
    if (fills && strength === 'share') return null
    if (fills) await markTranscriptFull(tx, row.id, dropped)
    const { accepted, reused, added } =
      kept.length > 0 ? await storeLines(tx, row.id, kept) : { accepted: [], reused: [], added: 0 }
    await indexPassages(tx, row.id, kept)
    if (input.speakers?.length || input.speakerNames?.length || input.speakerTurns?.length) {
      await holdNaming(tx, row.id)
    }
    if (input.speakers?.length) await labelSpeakers(tx, row.id, input.speakers)
    if (input.speakerNames?.length) await storeInferredNames(tx, row.id, input.speakerNames)
    const turns = input.speakerTurns ?? []
    await storeSpeakerTurns(tx, row.id, turns)
    // While it records, each batch of turns names its voices; once it has ended, each change of
    // labels too, as no Stop is left to come and name them.
    if (turns.length > 0 || (!isActive(row) && input.speakers?.length)) {
      await assignAppNames(tx, row.id)
    }
    if ((added > 0 || fills) && !isActive(row)) await summarizeLateLines(tx, row.id)
    /** A line that does not fit is accepted too, so the recorder is never left holding it. */
    return { accepted: [...accepted, ...dropped.map((line) => line.seq)], reused }
  })
}

/**
 * Takes a batch of lines, and the speakers of earlier ones, from the recorder; {@link AFTER_END}
 * decides what an ended meeting takes.
 */
export async function appendLines(
  reader: MeetingReader,
  input: AppendInput
): Promise<AppendResult> {
  const appended =
    (await tryAppend(reader, input, 'share')) ?? (await tryAppend(reader, input, 'update'))
  if (!appended) throw new Error('An upload holding the meeting alone was turned away')
  return appended
}

interface HeartbeatInput {
  meetingId: string
  capture: number
  status: ActiveStatus
}

/**
 * Reopening also holds the membership, which must come before the meeting's own lock: leaving the
 * organization takes them in that order. An ordinary heartbeat has no need of it.
 */
async function tryHeartbeat(
  actor: MeetingActor,
  input: HeartbeatInput,
  { reopening }: { reopening: boolean }
): Promise<{ row: Recording; alive?: Recording; mayReopen?: true }> {
  return db
    .transaction(async (tx) => {
      if (reopening) await holdMembership(tx, actor)
      const row = await lockOwnMeeting(tx, actor, input.meetingId, 'update')
      const now = new Date()
      requireCurrentCapture(row, input.capture)
      if (isSpent(row, now)) {
        return { row: isActive(row) ? await endCapture(tx, row, 'watchdog', now) : row }
      }
      if (!isActive(row)) {
        if (!(await reopens(tx, row))) return { row }
        if (!reopening) return { row, mayReopen: true as const }
      }
      const [alive] = await tx
        .update(meeting)
        .set({
          status: input.status,
          lastHeartbeatAt: now,
          recordedMs: recordedMsBy(row, now),
          endedAt: null,
          endedBy: null,
          updatedAt: now,
        })
        .where(eq(meeting.id, row.id))
        .returning(recordingColumns)
      return { row, alive }
    })
    .catch((error: unknown) => {
      throw lostRace(error) ? ended({ endedBy: 'watchdog' }) : error
    })
}

/**
 * Keeps a recording alive, and carries whether it is paused. Uploads never write the meeting row,
 * so this is the one regular write to it. It also reopens a meeting that was ended only because
 * its Mac was offline, unless the owner has since shared it or moved on to another.
 */
export async function heartbeat(actor: MeetingActor, input: HeartbeatInput): Promise<Recording> {
  const first = await tryHeartbeat(actor, input, { reopening: false })
  const { row, alive } = first.mayReopen
    ? await tryHeartbeat(actor, input, { reopening: true })
    : first
  if (!alive) throw ended(row)
  return alive
}

/** Whether so much of a recording is unbilled that its organization's usage must be checked. */
export function isBillingDue(row: Recording): boolean {
  return row.recordedMs - row.billedMs >= MEETING_BILLING_INTERVAL_MS
}

/** Bills a recording still under way, so that a long one counts towards usage as it goes. */
export async function billRecordedTime(meetingId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select(recordingColumns)
      .from(meeting)
      .where(eq(meeting.id, meetingId))
      .for('update')
    if (row) await billSoFar(tx, row)
  })
}

/**
 * Ends a recording at its owner's request, sent once every line is stored. A Stop left over from
 * before a resume changes nothing.
 */
export async function stopRecording(
  actor: MeetingActor,
  input: {
    meetingId: string
    capture: number
    /** The audio the recorder holds of this capture, when it may be transcribed again. */
    audio?: DeclaredAudio[]
  }
): Promise<
  Recording & {
    resumable: boolean
    refinement: { summaryRequestId: string; uploads: PendingUpload[] } | null
  }
> {
  return db.transaction(async (tx) => {
    const row = await lockOwnMeeting(tx, actor, input.meetingId, 'update')
    if (row.capture !== input.capture) return { ...row, resumable: false, refinement: null }
    const now = new Date()
    const stopped = await endByOwner(tx, row, now, input.audio)
    return {
      ...stopped,
      resumable: await mayResume(tx, stopped, now),
      refinement: await pendingUploads(tx, stopped),
    }
  })
}

async function endByOwner(
  tx: DbTransaction,
  row: Recording,
  now: Date,
  audio?: DeclaredAudio[]
): Promise<Recording> {
  if (isActive(row)) return endCapture(tx, row, 'owner', now, audio)
  if (row.endedBy !== 'watchdog') return row
  const [confirmed] = await tx
    .update(meeting)
    .set({ endedBy: 'owner', updatedAt: now })
    .where(eq(meeting.id, row.id))
    .returning(recordingColumns)
  // The Mac's Stop comes after its lines, so the watchdog's end is now final.
  if (confirmed.recordedMs > SILENT_RECORDING_MS) await warnIfNothingSaid(tx, confirmed, false)
  return confirmed
}

function abandoned(now: Date) {
  return and(
    /** Spelled out to match `meeting_one_active_recording_idx`, which holds only live recordings. */
    sql`${meeting.status} IN ('recording', 'paused')`,
    isNull(meeting.deletedAt),
    lt(meeting.lastHeartbeatAt, new Date(now.getTime() - MEETING_STALE_AFTER_MS))
  )
}

/** The lock is taken only if the recording is still abandoned once any heartbeat has committed. */
async function endIfAbandoned(meetingId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const now = new Date()
    const [row] = await tx
      .select(recordingColumns)
      .from(meeting)
      .where(and(eq(meeting.id, meetingId), abandoned(now)))
      .for('update')
    if (!row) return false
    await endCapture(tx, row, 'watchdog', now)
    return true
  })
}

/** Ends recordings whose Mac has gone silent, the longest silent first. */
export async function endAbandonedRecordings(): Promise<{ ended: number; failed: number }> {
  const candidates = await db
    .select({ id: meeting.id })
    .from(meeting)
    .where(abandoned(new Date()))
    .orderBy(meeting.lastHeartbeatAt)
    .limit(WATCHDOG_BATCH_SIZE)
  let endedCount = 0
  let failed = 0
  for (const { id } of candidates) {
    try {
      if (await endIfAbandoned(id)) endedCount++
    } catch (error) {
      failed++
      logger.error('Failed to end an abandoned recording', {
        meetingId: id,
        error: getErrorMessage(error),
      })
    }
  }
  return { ended: endedCount, failed }
}

/** Ends what a person leaving the organization is recording there. */
export async function endRecordingOnLeaving(
  tx: DbTransaction,
  actor: MeetingActor,
  now: Date
): Promise<void> {
  const [active] = await tx
    .select(recordingColumns)
    .from(meeting)
    .where(
      and(ownedMeetings(actor), inArray(meeting.status, ACTIVE_STATUSES), isNull(meeting.deletedAt))
    )
    .for('update')
  if (active) await endCapture(tx, active, 'access_lost', now)
}

/** The highest line number and `Speaker N` a meeting's lines and names hold. */
export async function highestNumbers(
  executor: DbOrTx,
  meetingId: string
): Promise<{ seq: number | null; speaker: number }> {
  const numbered = (label: typeof meetingSegment.speakerLabel | typeof meetingSpeaker.label) =>
    sql<
      number | null
    >`max(CASE WHEN ${label} ~ '^Speaker [0-9]{1,3}$' THEN substring(${label} from 9)::int END)`
  const [lines] = await executor
    .select({ seq: max(meetingSegment.seq), speaker: numbered(meetingSegment.speakerLabel) })
    .from(meetingSegment)
    .where(eq(meetingSegment.meetingId, meetingId))
  const [names] = await executor
    .select({ speaker: numbered(meetingSpeaker.label) })
    .from(meetingSpeaker)
    .where(eq(meetingSpeaker.meetingId, meetingId))
  return {
    seq: lines?.seq ?? null,
    speaker: Math.max(lines?.speaker ?? 0, names?.speaker ?? 0),
  }
}

/**
 * The lowest line number and speaker number nothing in a meeting holds. A capture transcribed
 * again was numbered after every line it had, past what its recorder counted to.
 */
export async function freeNumbers(
  meetingId: string
): Promise<{ nextSeq: number; nextSpeaker: number }> {
  const highest = await highestNumbers(db, meetingId)
  return { nextSeq: (highest.seq ?? -1) + 1, nextSpeaker: highest.speaker + 1 }
}

/** Continues a meeting just ended, on the Mac that recorded it, as its next capture. */
export async function resumeRecording(
  reader: MeetingReader,
  input: {
    meetingId: string
    capture: number
    deviceId: string
    callNoticePostedIn?: MeetingCallSurface
  }
): Promise<Recording> {
  try {
    return await db.transaction(async (tx) => {
      await holdMembership(tx, reader)
      const row = await lockOwnMeeting(tx, reader, input.meetingId, 'update')
      const now = new Date()
      const sameDevice = row.recorderDeviceId === input.deviceId
      if (isActive(row) && sameDevice && row.capture === input.capture) return row
      const resumable =
        sameDevice &&
        row.capture + 1 === input.capture &&
        (await mayResume(tx, row, now)) &&
        !(await isTranscriptExpired(tx, reader, row.id))
      if (!resumable) {
        throw new MeetingConflictError('not_resumable', 'This meeting can no longer be resumed')
      }
      await releaseActiveRecording(
        tx,
        reader.userId,
        { deviceId: input.deviceId, takeover: false, exceptId: row.id },
        now
      )
      const [resumed] = await tx
        .update(meeting)
        .set({
          status: 'recording',
          capture: input.capture,
          endedAt: null,
          endedBy: null,
          statusReason: null,
          lastHeartbeatAt: now,
          updatedAt: now,
          ...(input.callNoticePostedIn &&
            row.callNoticePostedAt === null && {
              callNoticePostedAt: now,
              callNoticePostedIn: input.callNoticePostedIn,
            }),
        })
        .where(eq(meeting.id, row.id))
        .returning(recordingColumns)
      return resumed
    })
  } catch (error) {
    throw lostRace(error) ? recordingElsewhere() : error
  }
}
