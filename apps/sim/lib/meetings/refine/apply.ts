import { db } from '@sim/db'
import {
  meeting,
  meetingAudio,
  meetingPassage,
  meetingSegment,
  meetingSpeaker,
  outboxEvent,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { and, eq, inArray, isNotNull, isNull, max, notExists, notInArray, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import {
  MEETING_LINE_OVERHEAD_BYTES,
  MEETING_PASSAGE_LINES,
  MEETING_SEQ_MAX,
  MEETING_TRANSCRIPT_MAX_BYTES,
} from '@/lib/meetings/constants'
import { highestNumbers, indexPassageNumbers, NOTES_SAVED_AFTER_MS } from '@/lib/meetings/recording'
import type { RefineRequest } from '@/lib/meetings/refine/event'
import {
  type CaptureLine,
  countWords,
  type HeardLine,
  inSpokenOrder,
  isClearlyWorse,
  labelVoices,
} from '@/lib/meetings/refine/lines'
import { queueBatchUsage } from '@/lib/meetings/refine/usage'
import { assignAppNames } from '@/lib/meetings/speaker-turns'
import { storeInferredNames } from '@/lib/meetings/speakers'
import { requestSummary } from '@/lib/meetings/summary/request'
import { startSummary } from '@/lib/meetings/summary/start'

const logger = createLogger('MeetingRefineApply')

const INSERT_BATCH = 500

type Track = 'me' | 'others'

/** One track as the second transcription heard it. */
export interface RefinedTrack {
  track: Track
  lines: HeardLine[]
  /** Names the provider gave voices, by its own IDs. */
  voiceNames: Record<string, string>
  audioMs: number
  model: string
}

/** The audio rows of the capture a request transcribes again. */
export const audioOfRequest = ({ meetingId, capture, summaryRequestId }: RefineRequest) =>
  and(
    eq(meetingAudio.meetingId, meetingId),
    eq(meetingAudio.capture, capture),
    eq(meetingAudio.summaryRequestId, summaryRequestId)
  )

/** The meeting while its summary still waits for this request's second transcription. */
export const meetingAwaiting = (request: RefineRequest) =>
  and(
    eq(meeting.id, request.meetingId),
    eq(meeting.status, 'processing'),
    eq(meeting.summaryRequestId, request.summaryRequestId),
    eq(meeting.capture, request.capture),
    isNull(meeting.deletedAt)
  )

interface HeldMeeting {
  id: string
  capture: number
  endedAt: Date | null
  ownerUserId: string
  organizationId: string
  transcriptReadable: boolean
}

/**
 * The meeting, locked until commit, while its summary still waits for this capture's second
 * transcription and has not begun: resumed, deleted, given another summary request, or with that
 * summary started, it is null. The summary's outbox row is locked too, and the outbox claims rows
 * with `SKIP LOCKED`, so the summary cannot begin before this commits. One running on Trigger.dev
 * is `pending` again while the outbox waits to check on it, with an attempt used by its start.
 */
async function holdAwaitingMeeting(
  tx: DbTransaction,
  request: RefineRequest
): Promise<HeldMeeting | null> {
  const [row] = await tx
    .select({
      id: meeting.id,
      capture: meeting.capture,
      endedAt: meeting.endedAt,
      ownerUserId: meeting.ownerUserId,
      organizationId: meeting.organizationId,
      transcriptReadable: sql<boolean>`${meeting.transcriptDeletedAt} IS NULL AND NOT ${meeting.transcriptDeleting} AND ${meeting.transcriptFullAtMs} IS NULL`,
    })
    .from(meeting)
    .where(meetingAwaiting(request))
    .for('update')
  if (!row) return null
  const [summary] = await tx
    .select({ status: outboxEvent.status, attempts: outboxEvent.attempts })
    .from(outboxEvent)
    .where(eq(outboxEvent.id, request.summaryRequestId))
    .for('update')
  return summary?.status === 'pending' && summary.attempts === 0 ? row : null
}

/**
 * Gives the voices their labels' names after a capture's lines were replaced: what the provider
 * inferred a voice is called goes to the label it took, and an inferred name whose label no line
 * holds any more goes. A name its owner gave stays, heard or not, so nothing they typed is lost.
 * Whatever is worked out from labels must be worked out again once this has run.
 */
async function relabelSpeakers(
  tx: DbTransaction,
  meetingId: string,
  names: { label: string; name: string }[]
): Promise<void> {
  await storeInferredNames(tx, meetingId, names)
  const heard = tx
    .select({ seq: meetingSegment.seq })
    .from(meetingSegment)
    .where(
      and(
        eq(meetingSegment.meetingId, meetingId),
        eq(meetingSegment.track, 'others'),
        eq(meetingSegment.speakerLabel, meetingSpeaker.label)
      )
    )
  await tx
    .delete(meetingSpeaker)
    .where(
      and(
        eq(meetingSpeaker.meetingId, meetingId),
        isNull(meetingSpeaker.ownerName),
        notExists(heard)
      )
    )
  const [unheard] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(meetingSpeaker)
    .where(
      and(
        eq(meetingSpeaker.meetingId, meetingId),
        isNotNull(meetingSpeaker.ownerName),
        notExists(heard)
      )
    )
  if (unheard && unheard.count > 0) {
    logger.warn('Owner-named voices no longer heard after a second transcription', {
      meetingId,
      count: unheard.count,
    })
  }
}

/**
 * Replaces a capture's lines with what the second transcription heard, and returns the tracks it
 * used. A track that heard far less than live did keeps its live lines; the capture's lines are
 * all numbered again, after every line the meeting has, in the order they were said, so the
 * transcript still reads in order. Nothing changes when no track is used, or when the result would
 * not fit the transcript's limits.
 */
async function replaceCaptureLines(
  tx: DbTransaction,
  held: HeldMeeting,
  refined: RefinedTrack[]
): Promise<RefinedTrack[]> {
  const live = await tx
    .select({
      seq: meetingSegment.seq,
      kind: meetingSegment.kind,
      track: meetingSegment.track,
      speakerLabel: meetingSegment.speakerLabel,
      text: meetingSegment.text,
      startMs: meetingSegment.startMs,
      endMs: meetingSegment.endMs,
    })
    .from(meetingSegment)
    .where(and(eq(meetingSegment.meetingId, held.id), eq(meetingSegment.capture, held.capture)))
  const liveSpeech = (track: Track) =>
    live.filter((line) => line.kind === 'speech' && line.track === track)
  const used = refined.filter(({ track, lines }) => {
    const heardWords = lines.reduce((total, line) => total + countWords(line.text), 0)
    const liveWords = liveSpeech(track).reduce((total, line) => total + countWords(line.text), 0)
    const worse = isClearlyWorse(heardWords, liveWords)
    if (worse) {
      logger.warn('Kept live lines: the second transcription heard far less', {
        meetingId: held.id,
        track,
        heardWords,
        liveWords,
      })
    }
    return !worse
  })
  if (used.length === 0) return []

  const others = used.find(({ track }) => track === 'others')
  const labels = others
    ? labelVoices(others.lines, liveSpeech('others'), (await highestNumbers(tx, held.id)).speaker)
    : new Map<string, string>()
  const unnumbered = ({ seq, ...line }: (typeof live)[number]): CaptureLine => line
  const lines: CaptureLine[] = live.filter((line) => line.kind === 'gap').map(unnumbered)
  for (const track of ['me', 'others'] as const) {
    const heard = used.find((each) => each.track === track)
    if (!heard) {
      lines.push(...liveSpeech(track).map(unnumbered))
      continue
    }
    lines.push(
      ...heard.lines.map(({ text, startMs, endMs, voice }) => ({
        kind: 'speech' as const,
        track,
        speakerLabel: track === 'others' && voice !== null ? (labels.get(voice) ?? null) : null,
        text,
        startMs,
        endMs,
      }))
    )
  }
  const ordered = inSpokenOrder(lines)

  const [existing] = await tx
    .select({
      lastSeq: max(meetingSegment.seq),
      otherBytes: sql<number>`coalesce(sum(octet_length(${meetingSegment.text}) + ${MEETING_LINE_OVERHEAD_BYTES}) FILTER (WHERE ${meetingSegment.capture} <> ${held.capture}), 0)::int`,
    })
    .from(meetingSegment)
    .where(eq(meetingSegment.meetingId, held.id))
  const bytes = ordered.reduce(
    (total, line) => total + Buffer.byteLength(line.text) + MEETING_LINE_OVERHEAD_BYTES,
    existing?.otherBytes ?? 0
  )
  const firstSeq = (existing?.lastSeq ?? -1) + 1
  if (bytes > MEETING_TRANSCRIPT_MAX_BYTES || firstSeq + ordered.length - 1 > MEETING_SEQ_MAX) {
    logger.warn('Kept live lines: the second transcription would not fit', {
      meetingId: held.id,
      bytes,
      lines: ordered.length,
    })
    return []
  }

  const removed = await tx
    .delete(meetingSegment)
    .where(and(eq(meetingSegment.meetingId, held.id), eq(meetingSegment.capture, held.capture)))
    .returning({ seq: meetingSegment.seq })
  const numbered = ordered.map((line, index) => ({
    meetingId: held.id,
    seq: firstSeq + index,
    capture: held.capture,
    ...line,
  }))
  for (const batch of chunkArray(numbered, INSERT_BATCH)) {
    await tx.insert(meetingSegment).values(batch)
  }

  const passageOf = (seq: number) => Math.floor(seq / MEETING_PASSAGE_LINES)
  const touched = [
    ...new Set([
      ...removed.map(({ seq }) => passageOf(seq)),
      ...numbered.map(({ seq }) => passageOf(seq)),
    ]),
  ]
  for (const batch of chunkArray(touched, INSERT_BATCH)) {
    await tx
      .delete(meetingPassage)
      .where(and(eq(meetingPassage.meetingId, held.id), inArray(meetingPassage.passage, batch)))
  }
  const passage = sql<number>`floor(${meetingSegment.seq} / ${MEETING_PASSAGE_LINES})::int`
  const remaining: number[] = []
  for (const batch of chunkArray(touched, INSERT_BATCH)) {
    const rows = await tx
      .selectDistinct({ passage })
      .from(meetingSegment)
      .where(and(eq(meetingSegment.meetingId, held.id), inArray(passage, batch)))
    remaining.push(...rows.map((row) => row.passage))
  }
  await indexPassageNumbers(tx, held.id, remaining)

  if (others) {
    const names = [...labels].flatMap(([voice, label]) => {
      const name = others.voiceNames[voice]
      return name ? [{ label, name }] : []
    })
    await relabelSpeakers(tx, held.id, names)
  }
  await tx
    .update(meeting)
    .set({ transcriptRevision: sql`${meeting.transcriptRevision} + 1`, updatedAt: new Date() })
    .where(eq(meeting.id, held.id))
  return used
}

/**
 * Ends a capture's second transcription: its lines replaced by what was heard where that is
 * better, and the summary it held back asked for now. Nothing happens once the summary no longer
 * waits for it. Each track used is billed; its audio rows say what became of them.
 */
export async function finishRefinement(
  request: RefineRequest,
  refined: RefinedTrack[]
): Promise<void> {
  const outcome = await db.transaction(async (tx) => {
    const ofCapture = audioOfRequest(request)
    const held = await holdAwaitingMeeting(tx, request)
    if (!held) {
      // Done with either way, so that nothing transcribes it again.
      await tx
        .update(meetingAudio)
        .set({ status: 'failed', failureReason: 'superseded' })
        .where(and(ofCapture, eq(meetingAudio.status, 'uploaded')))
      return 'superseded' as const
    }
    const used =
      held.transcriptReadable && refined.length > 0
        ? await replaceCaptureLines(tx, held, refined)
        : []
    // The new labels take the names the meeting app showed, before the notes are asked for.
    if (used.length > 0) await assignAppNames(tx, held.id)
    const usedTracks = used.map(({ track }) => track)
    if (usedTracks.length > 0) {
      await tx
        .update(meetingAudio)
        .set({ status: 'transcribed' })
        .where(and(ofCapture, inArray(meetingAudio.track, usedTracks)))
    }
    await tx
      .update(meetingAudio)
      .set({ status: 'failed', failureReason: 'not_used' })
      .where(
        and(
          ofCapture,
          eq(meetingAudio.status, 'uploaded'),
          usedTracks.length > 0 ? notInArray(meetingAudio.track, usedTracks) : undefined
        )
      )
    for (const { track, audioMs, model } of used) {
      await queueBatchUsage(tx, {
        meetingId: held.id,
        ownerUserId: held.ownerUserId,
        organizationId: held.organizationId,
        capture: held.capture,
        track,
        audioMs,
        model,
      })
    }
    // Notes typed just before Stop still have their time to reach the summary.
    const notesSavedAt = (held.endedAt?.getTime() ?? 0) + NOTES_SAVED_AFTER_MS
    await requestSummary(tx, held, { delayMs: Math.max(0, notesSavedAt - Date.now()) })
    return used.length > 0 ? ('replaced' as const) : ('kept' as const)
  })
  if (outcome !== 'superseded') startSummary(request.meetingId)
  logger.info('Second transcription finished', {
    meetingId: request.meetingId,
    capture: request.capture,
    outcome,
  })
}
