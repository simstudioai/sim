import { db } from '@sim/db'
import { meeting, meetingAudio, meetingSegment } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, eq, inArray, lt, max } from 'drizzle-orm'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { BATCH_KEYTERM_LIMITS, readMeetingKeyterms } from '@/lib/meetings/keyterms'
import {
  audioOfRequest,
  finishRefinement,
  meetingAwaiting,
  type RefinedTrack,
} from '@/lib/meetings/refine/apply'
import {
  REFINE_APPLY_MARGIN_MS,
  REFINE_BACKSTOP_MS,
  REFINE_BATCH_CALL_TIMEOUT_MS,
} from '@/lib/meetings/refine/constants'
import type { RefineRequest } from '@/lib/meetings/refine/event'
import { buildLines, countWords, withinCapture } from '@/lib/meetings/refine/lines'
import { audioReadUrl, deleteAudio } from '@/lib/meetings/refine/storage'
import { batchSpeechModel } from '@/lib/speech/batch/catalog'
import { BatchSpeechError, transcribeBatch } from '@/lib/speech/batch/elevenlabs'

const logger = createLogger('MeetingRefine')

/** A word placed past the capture's end by this much is taken to be the clock's drift, not a misfit. */
const END_TOLERANCE_MS = 5_000
/** More of a track's words than this falling outside its capture means its timeline is wrong. */
const MAX_OUTSIDE_SHARE = 0.02

type AudioRow = typeof meetingAudio.$inferSelect

interface RefineOptions {
  lastAttempt: boolean
  /** Where ElevenLabs' batch API is, when not its own address: a stand-in, in tests. */
  batchEndpoint?: string
}

/** Whether a second transcription still has something to do for this request. */
export async function awaitsRefinement(request: RefineRequest): Promise<boolean> {
  const [row] = await db
    .select({ track: meetingAudio.track })
    .from(meetingAudio)
    .where(
      and(audioOfRequest(request), inArray(meetingAudio.status, ['awaiting_upload', 'uploaded']))
    )
    .limit(1)
  return row !== undefined
}

/**
 * Deletes the audio of tracks that were uploaded. Audio that never arrived is left to the sweep,
 * since an upload under way may yet finish. The sweep deletes these again too, once no upload URL
 * can still write.
 */
async function deleteUploaded(rows: AudioRow[]): Promise<void> {
  for (const row of rows) {
    try {
      await deleteAudio(row.storageKey)
    } catch (error) {
      logger.warn('Could not delete meeting audio; the sweep will', {
        meetingId: row.meetingId,
        track: row.track,
        error: getErrorMessage(error),
      })
    }
  }
}

async function markTracks(
  request: RefineRequest,
  tracks: AudioRow['track'][],
  from: AudioRow['status'],
  to: 'failed' | 'abandoned',
  reason: string
): Promise<void> {
  if (tracks.length === 0) return
  await db
    .update(meetingAudio)
    .set({ status: to, failureReason: reason })
    .where(
      and(
        audioOfRequest(request),
        eq(meetingAudio.status, from),
        inArray(meetingAudio.track, tracks)
      )
    )
}

/** Where the meeting's earlier captures ended, as their lines say: this one began after. */
async function earlierCapturesEndMs({ meetingId, capture }: RefineRequest): Promise<number> {
  const [row] = await db
    .select({ endMs: max(meetingSegment.endMs) })
    .from(meetingSegment)
    .where(and(eq(meetingSegment.meetingId, meetingId), lt(meetingSegment.capture, capture)))
  return row?.endMs ?? 0
}

type TrackResult = { row: AudioRow; refined: RefinedTrack } | { row: AudioRow; error: unknown }

/** Ends these tracks untranscribed: audio still awaited is abandoned, uploaded audio deleted. */
async function dropTracks(request: RefineRequest, rows: AudioRow[], reason: string): Promise<void> {
  const tracks = rows.map(({ track }) => track)
  await markTracks(request, tracks, 'awaiting_upload', 'abandoned', reason)
  await markTracks(request, tracks, 'uploaded', 'failed', reason)
  await deleteUploaded(rows.filter(({ status }) => status === 'uploaded'))
}

/**
 * Gives up on a capture's second transcription: its audio goes, and the summary it held back is
 * asked for now, from the live transcript.
 */
export async function abandonRefinement(request: RefineRequest, reason: string): Promise<void> {
  await dropTracks(
    request,
    await db.select().from(meetingAudio).where(audioOfRequest(request)),
    reason
  )
  await finishRefinement(request, [])
}

/**
 * Transcribes a capture again from the audio its recorder uploaded, and replaces its lines with
 * what was heard, before its summary is written. Audio not uploaded by now is gone without. A
 * failure that trying again may fix is thrown until the last attempt; any other leaves that track
 * as it was heard live. The summary is asked for whatever happens, unless the meeting moved on.
 */
export async function refineMeeting(
  request: RefineRequest,
  { lastAttempt, batchEndpoint }: RefineOptions
): Promise<void> {
  const rows = await db.select().from(meetingAudio).where(audioOfRequest(request))
  if (rows.length === 0) return
  const [state] = await db
    .select({
      organizationId: meeting.organizationId,
      startedAt: meeting.startedAt,
      endedAt: meeting.endedAt,
    })
    .from(meeting)
    .where(meetingAwaiting(request))
  if (!state || !state.endedAt) {
    await dropTracks(request, rows, 'superseded')
    return
  }
  await markTracks(
    request,
    rows.map(({ track }) => track),
    'awaiting_upload',
    'abandoned',
    'not_uploaded'
  )
  // Read after the cut-off: a report taken just before it still counts.
  const uploaded = (await db.select().from(meetingAudio).where(audioOfRequest(request))).filter(
    ({ status }) => status === 'uploaded'
  )

  const createdAt = Math.min(...rows.map((row) => row.createdAt.getTime()))
  const remainingMs = createdAt + REFINE_BACKSTOP_MS - REFINE_APPLY_MARGIN_MS - Date.now()
  if (uploaded.length === 0 || remainingMs <= 0) {
    await dropTracks(request, uploaded, 'timed_out')
    await finishRefinement(request, [])
    return
  }

  const signal = AbortSignal.timeout(Math.min(REFINE_BATCH_CALL_TIMEOUT_MS, remainingMs))
  const keyterms = await readMeetingKeyterms(request.meetingId, BATCH_KEYTERM_LIMITS)
  const capture = {
    startMs: Math.max(0, (await earlierCapturesEndMs(request)) - END_TOLERANCE_MS),
    endMs: state.endedAt.getTime() - state.startedAt.getTime() + END_TOLERANCE_MS,
  }

  const transcribeTrack = async (row: AudioRow): Promise<TrackResult> => {
    try {
      const transcript = await transcribeBatch(
        {
          source: { url: await audioReadUrl(row.storageKey) },
          diarize: row.track === 'others',
          keyterms,
        },
        { signal, endpoint: batchEndpoint }
      )
      const { kept, outsideWords } = withinCapture(
        buildLines(transcript.words, row.track, row.timeline ?? []),
        capture
      )
      const words = transcript.words.length
      if (words > 0 && outsideWords > MAX_OUTSIDE_SHARE * words) {
        throw new Error('The audio does not line up with the meeting')
      }
      logger.info('Track transcribed again', {
        meetingId: row.meetingId,
        track: row.track,
        words,
        heardWords: kept.reduce((total, line) => total + countWords(line.text), 0),
        fields: transcript.fields,
      })
      return {
        row,
        refined: {
          track: row.track,
          lines: kept,
          voiceNames: transcript.speakerNames,
          // Billed for what ElevenLabs heard, should the recorder have said less.
          audioMs: Math.max(
            row.durationMs ?? 0,
            Math.round((transcript.words.at(-1)?.end ?? 0) * 1_000)
          ),
          model: batchSpeechModel(keyterms),
        },
      }
    } catch (error) {
      return { row, error }
    }
  }

  const results = await runWithOutboundOrganization(state.organizationId, () =>
    Promise.all(uploaded.map(transcribeTrack))
  )
  const failures = results.flatMap((result) => ('error' in result ? [result] : []))
  const retryable = failures.some(
    ({ error }) => error instanceof BatchSpeechError && error.retryable
  )
  // Trying again transcribes every track again, so only when none came through, never to pay twice.
  if (retryable && !lastAttempt && failures.length === results.length) {
    throw new Error('A track could not be transcribed again yet')
  }
  for (const { row, error } of failures) {
    logger.warn('Kept live lines: the track could not be transcribed again', {
      meetingId: row.meetingId,
      track: row.track,
      reason: error instanceof BatchSpeechError ? error.reason : 'other',
      error: getErrorMessage(error),
    })
  }
  try {
    await markTracks(
      request,
      failures.map(({ row }) => row.track),
      'uploaded',
      'failed',
      'transcription_failed'
    )
    // What was heard is saved before its audio goes; a worker that dies between leaves the audio
    // to the sweep, never the meeting without what was heard.
    await finishRefinement(
      request,
      results.flatMap((result) => ('refined' in result ? [result.refined] : []))
    )
  } catch (error) {
    // Transcribed and paid for: trying again would pay for every track again. The notes go ahead
    // from the live lines, by this or, failing that too, by the summary's backstop.
    logger.error('Could not save the second transcription; notes use the live lines', {
      meetingId: request.meetingId,
      capture: request.capture,
      error: getErrorMessage(error),
    })
    await abandonRefinement(request, 'save_failed').catch((abandonError: unknown) =>
      logger.error('Could not hand the meeting back to its live lines', {
        meetingId: request.meetingId,
        error: getErrorMessage(abandonError),
      })
    )
  }
  await deleteUploaded(uploaded)
}

/**
 * One attempt at a capture's second transcription. A failure is thrown for another attempt, and on
 * the last one gives up on it, which asks for the summary from the live lines.
 */
export async function refineOrAbandon(request: RefineRequest, lastAttempt: boolean): Promise<void> {
  try {
    await refineMeeting(request, { lastAttempt })
  } catch (error) {
    if (!lastAttempt) throw error
    logger.error('Gave up on transcribing a meeting again', {
      meetingId: request.meetingId,
      capture: request.capture,
      error: getErrorMessage(error),
    })
    await abandonRefinement(request, 'never_finished')
  }
}
