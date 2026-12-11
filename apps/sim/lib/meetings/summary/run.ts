import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { SummaryError } from '@/lib/meetings/summary/errors'
import {
  failSummary,
  loadSummarySource,
  type SummaryFailure,
  type SummarySource,
  saveSummary,
} from '@/lib/meetings/summary/store'
import { lookUpTerms } from '@/lib/meetings/summary/terms'
import { openSummaryBilling, recordSummaryUsage } from '@/lib/meetings/summary/usage'
import { type WrittenSummary, writeSummary } from '@/lib/meetings/summary/write'
import { organizationRoutes } from '@/lib/navigation/paths'

const logger = createLogger('MeetingSummaryRun')

/** Leaves the task time to save, or to record that it failed. */
const WRITE_TIMEOUT_MS = 240_000
/** No organization's plan includes meetings yet. */
const MEETINGS_INCLUDED = false
/** Less speech than this is not worth summarizing. */
const MIN_SPEECH_MS = 60_000

function speechMs({ lines }: SummarySource): number {
  return lines
    .filter((line) => line.kind === 'speech' && line.text.trim())
    .reduce((total, line) => total + line.endMs - line.startMs, 0)
}

async function write(source: SummarySource): Promise<WrittenSummary | null> {
  if (speechMs(source) < MIN_SPEECH_MS) return null
  const signal = AbortSignal.timeout(WRITE_TIMEOUT_MS)
  const billing = await openSummaryBilling(source, MEETINGS_INCLUDED)
  const { root } = organizationRoutes(source.organizationId)
  try {
    return await writeSummary(
      {
        title: source.title,
        startedAt: source.startedAt,
        timeZone: source.timeZone,
        ownerName: source.ownerName,
        description: source.calendarEvent?.description ?? null,
        notes: source.notes,
        lines: source.lines,
        url: `${getBaseUrl()}${root}/meetings/${source.id}`,
      },
      {
        signal,
        onUsage: (response) => recordSummaryUsage(billing, source.id, response),
        lookUp: (terms, stop) => lookUpTerms(source, terms, stop),
      }
    )
  } catch (error) {
    if (signal.aborted) throw new SummaryError('timed_out', 'Writing the summary took too long')
    throw error
  }
}

function failureOf(error: unknown): SummaryFailure {
  return error instanceof SummaryError ? error.reason : 'model_failed'
}

/**
 * Summarizes a meeting that is waiting for it, as it stands now; any other meeting is left alone,
 * so a late or repeated run does nothing. Throws to be tried again, until the last attempt, which
 * leaves the meeting `failed`.
 */
export async function summarizeMeeting(
  meetingId: string,
  { lastAttempt }: { lastAttempt: boolean }
): Promise<void> {
  const source = await loadSummarySource(meetingId)
  if (!source) return
  try {
    const outcome = await saveSummary(source, await write(source))
    if (outcome === 'transcript_changed')
      throw new SummaryError('transcript_changed', 'The transcript grew while it was summarized')
    logger.info('Meeting summary finished', { meetingId, outcome })
  } catch (error) {
    const reason = failureOf(error)
    logger.warn('Meeting summary failed', { meetingId, reason, error: getErrorMessage(error) })
    if (!lastAttempt && reason !== 'usage_limit') throw error
    await failSummary(meetingId, reason, source)
  }
}
