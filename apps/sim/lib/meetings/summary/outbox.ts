import { isTriggerDevEnabled } from '@/lib/core/config/env-flags'
import {
  deferOutboxHandler,
  type OutboxHandlerRegistry,
  withOutboxHandlerTimeout,
} from '@/lib/core/outbox/service'
import {
  MEETING_SUMMARY_EVENT,
  MEETING_SUMMARY_TASK_ID,
  summaryRequestSchema,
} from '@/lib/meetings/summary/event'
import { awaitsSummary, failSummary } from '@/lib/meetings/summary/store'
import type { meetingSummaryTask } from '@/background/meeting-summary'

/** Longer than a run and its retries take, so a run still going is never started again. */
const CHECK_BACK_AFTER_MS = 20 * 60_000
/** Longer than one attempt takes in this process. */
const HANDLER_TIMEOUT_MS = 300_000

/**
 * Where Trigger.dev is enabled, starts the summary there and checks back: a run that died without
 * a trace leaves the meeting `processing`, and is started again until the event runs out of
 * attempts. Elsewhere writes it here, one attempt at a time. A request whose ending has passed is
 * dropped.
 */
export const meetingSummaryOutboxHandlers = {
  [MEETING_SUMMARY_EVENT]: withOutboxHandlerTimeout(async (payload, context) => {
    const request = summaryRequestSchema.parse(payload)
    if (!(await awaitsSummary(request))) return
    const lastAttempt = context.attempts + 1 >= context.maxAttempts
    if (!isTriggerDevEnabled) {
      const { summarizeMeeting } = await import('@/lib/meetings/summary/run')
      await summarizeMeeting(request, { lastAttempt })
      return
    }
    if (lastAttempt) {
      await failSummary(request, 'never_finished')
      return
    }
    const [{ tasks }, { resolveTriggerRegion }] = await Promise.all([
      import('@trigger.dev/sdk'),
      import('@/lib/core/async-jobs/region'),
    ])
    await tasks.trigger<typeof meetingSummaryTask>(MEETING_SUMMARY_TASK_ID, request, {
      idempotencyKey: `${context.eventId}:${context.attempts}`,
      region: await resolveTriggerRegion(),
    })
    return deferOutboxHandler('Waiting for the meeting summary', CHECK_BACK_AFTER_MS)
  }, HANDLER_TIMEOUT_MS),
} satisfies OutboxHandlerRegistry
