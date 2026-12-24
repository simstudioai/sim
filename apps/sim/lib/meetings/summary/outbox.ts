import { isTriggerAvailable } from '@/lib/core/config/trigger-availability'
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
/** A run that has not started by then expires, so the next check-back starts another. */
const RUN_TTL = '30m'
/** Longer than one attempt takes in this process. */
const HANDLER_TIMEOUT_MS = 300_000
/** A run that has not finished: waiting to start, running, or between retries. */
const UNFINISHED_STATUSES = [
  'PENDING_VERSION',
  'DELAYED',
  'QUEUED',
  'DEQUEUED',
  'EXECUTING',
  'WAITING',
] as const

/**
 * Where Trigger.dev is available, starts the summary there and checks back: while a run started for
 * the request has not finished, it waits without using up an attempt; a run that finished without
 * a summary leaves the meeting `processing`, and is started again until the event runs out of
 * attempts. Elsewhere writes it here, one attempt at a time. A request whose ending has passed is
 * dropped.
 */
export const meetingSummaryOutboxHandlers = {
  [MEETING_SUMMARY_EVENT]: withOutboxHandlerTimeout(async (payload, context) => {
    const request = summaryRequestSchema.parse(payload)
    const lastAttempt = context.attempts + 1 >= context.maxAttempts
    if (!isTriggerAvailable()) {
      const { summarizeMeeting } = await import('@/lib/meetings/summary/run')
      await summarizeMeeting(request, { lastAttempt })
      return
    }
    if (!(await awaitsSummary(request))) return
    const [{ runs, tasks }, { resolveTriggerRegion }] = await Promise.all([
      import('@trigger.dev/sdk'),
      import('@/lib/core/async-jobs/region'),
    ])
    const tag = `summaryRequest:${request.id}`
    const unfinished = await runs.list({ tag, status: [...UNFINISHED_STATUSES], limit: 1 })
    if (unfinished.data.length > 0) {
      return deferOutboxHandler('Waiting for the meeting summary', CHECK_BACK_AFTER_MS, false)
    }
    if (lastAttempt) {
      await failSummary(request, 'never_finished')
      return
    }
    await tasks.trigger<typeof meetingSummaryTask>(MEETING_SUMMARY_TASK_ID, request, {
      idempotencyKey: `${context.eventId}:${context.attempts}`,
      tags: [tag],
      ttl: RUN_TTL,
      region: await resolveTriggerRegion(),
    })
    return deferOutboxHandler('Waiting for the meeting summary', CHECK_BACK_AFTER_MS)
  }, HANDLER_TIMEOUT_MS),
} satisfies OutboxHandlerRegistry
