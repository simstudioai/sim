import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { MEETING_MIN_SPEECH_MS } from '@/lib/meetings/constants'
import { SummaryError } from '@/lib/meetings/summary/errors'
import type { SummaryRequest } from '@/lib/meetings/summary/event'
import { summarizeNewMaterial } from '@/lib/meetings/summary/request'
import {
  failSummary,
  loadSummarySource,
  saveSummary,
  type SummaryFailure,
  type SummarySource,
} from '@/lib/meetings/summary/store'
import { openSummaryBilling, recordSummaryUsage } from '@/lib/meetings/summary/usage'
import { NAMING_TIMEOUT_MS, writeSummary, type WrittenSummary } from '@/lib/meetings/summary/write'
import { organizationRoutes } from '@/lib/navigation/paths'

const logger = createLogger('MeetingSummaryRun')

/**
 * The summary's own four minutes, after the voices are named, which leaves the task time to save,
 * or to record that it failed.
 */
const WRITE_TIMEOUT_MS = 240_000 + NAMING_TIMEOUT_MS
/** Failures that trying again cannot fix, so the first is the last. */
const FINAL_FAILURES: ReadonlySet<SummaryFailure> = new Set(['usage_limit', 'model_unavailable'])

function speechMs({ lines }: SummarySource): number {
  return lines
    .filter((line) => line.kind === 'speech' && line.text.trim())
    .reduce((total, line) => total + line.endMs - line.startMs, 0)
}

async function write(source: SummarySource): Promise<WrittenSummary | null> {
  if (speechMs(source) < MEETING_MIN_SPEECH_MS) return null
  const signal = AbortSignal.timeout(WRITE_TIMEOUT_MS)
  const billing = await openSummaryBilling(source)
  try {
    return await writeSummary(
      {
        title: source.title,
        startedAt: source.startedAt,
        timeZone: source.timeZone,
        ownerName: source.ownerName,
        description: source.calendarEvent?.description ?? null,
        attendees: source.attendees.map(({ name, email }) => ({ name, email })),
        ownAddress: source.calendarEvent?.ownAddress ?? null,
        notes: source.notes,
        lines: source.lines,
        givenNames: source.givenNames,
        transcriptFullAtMs: source.transcript.fullAtMs,
        url: `${getBaseUrl()}${organizationRoutes(source.organizationId).meeting(source.id)}`,
      },
      {
        organizationId: source.organizationId,
        payer: billing.attribution,
        signal,
        onUsage: (call, response, isBYOK) =>
          recordSummaryUsage(billing, source, call, response, isBYOK),
      }
    )
  } catch (error) {
    if (signal.aborted) throw new SummaryError('timed_out', 'Writing the summary took too long')
    if (error instanceof SummaryError) throw error
    throw new SummaryError('model_failed', getErrorMessage(error))
  }
}

function failureOf(error: unknown): SummaryFailure {
  return error instanceof SummaryError ? error.reason : 'internal'
}

/**
 * Writes the summary a meeting is waiting for, as it stands now. One whose ending has passed is
 * left alone, so a late or repeated run does nothing. Throws to be tried again, until the last
 * attempt, which leaves the meeting `failed`. Lines, notes or a change of calendar event meanwhile
 * are not a failure: the meeting is summarized again with them, though only once for notes.
 */
export async function summarizeMeeting(
  request: SummaryRequest,
  { lastAttempt }: { lastAttempt: boolean }
): Promise<void> {
  const { meetingId } = request
  try {
    const source = await loadSummarySource(request)
    if (!source) return
    const outcome = await saveSummary(source, await write(source))
    if (outcome !== 'saved' && outcome !== 'superseded')
      await summarizeNewMaterial(request, outcome)
    logger.info('Meeting summary finished', { meetingId, outcome })
  } catch (error) {
    const reason = failureOf(error)
    logger.warn('Meeting summary failed', { meetingId, reason, error: getErrorMessage(error) })
    if (!lastAttempt && !FINAL_FAILURES.has(reason)) throw error
    await failSummary(request, reason)
  }
}
