import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isTriggerDevEnabled } from '@/lib/core/config/env-flags'
import {
  deferOutboxHandler,
  type OutboxHandlerRegistry,
  withOutboxHandlerTimeout,
} from '@/lib/core/outbox/service'
import {
  MEETING_REFINE_EVENT,
  MEETING_REFINE_TASK_ID,
  refineRequestSchema,
} from '@/lib/meetings/refine/event'
import type { meetingRefineTask } from '@/background/meeting-refine'

const logger = createLogger('MeetingRefineOutbox')

/** Longer than a run and its retries take, so a run still going is never started again. */
const CHECK_BACK_AFTER_MS = 20 * 60_000
/** A run that has not started by then expires, and the next check-back gives up on it. */
const RUN_TTL = '15m'
/** Longer than one attempt takes in this process, whose transcription calls stop at seven minutes. */
const HANDLER_TIMEOUT_MS = 540_000
const UNFINISHED_STATUSES = [
  'PENDING_VERSION',
  'DELAYED',
  'QUEUED',
  'DEQUEUED',
  'EXECUTING',
  'WAITING',
] as const

/**
 * Where Trigger.dev is enabled, transcribes the capture again there and checks back: while its run
 * has not finished, it waits; a run that finished without ending the request is started again
 * until the event runs out of attempts, and the last gives up, which asks for the summary. Elsewhere
 * it runs here, one attempt at a time.
 */
export const meetingRefineOutboxHandlers = {
  [MEETING_REFINE_EVENT]: withOutboxHandlerTimeout(async (payload, context) => {
    const request = refineRequestSchema.parse(payload)
    const lastAttempt = context.attempts + 1 >= context.maxAttempts
    const { abandonRefinement, awaitsRefinement, refineMeeting } =
      await import('@/lib/meetings/refine/run')
    if (!isTriggerDevEnabled) {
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
      return
    }
    // Every track reported unusable, or a run that stopped before asking for the summary.
    if (!(await awaitsRefinement(request))) {
      await abandonRefinement(request, 'nothing_to_transcribe')
      return
    }
    const [{ runs, tasks }, { resolveTriggerRegion }] = await Promise.all([
      import('@trigger.dev/sdk'),
      import('@/lib/core/async-jobs/region'),
    ])
    const tag = `refineRequest:${request.summaryRequestId}`
    const unfinished = await runs.list({ tag, status: [...UNFINISHED_STATUSES], limit: 1 })
    if (unfinished.data.length > 0) {
      return deferOutboxHandler('Waiting for the second transcription', CHECK_BACK_AFTER_MS, false)
    }
    if (lastAttempt) {
      await abandonRefinement(request, 'never_finished')
      return
    }
    await tasks.trigger<typeof meetingRefineTask>(MEETING_REFINE_TASK_ID, request, {
      idempotencyKey: `${context.eventId}:${context.attempts}`,
      tags: [tag],
      ttl: RUN_TTL,
      region: await resolveTriggerRegion(),
    })
    return deferOutboxHandler('Waiting for the second transcription', CHECK_BACK_AFTER_MS)
  }, HANDLER_TIMEOUT_MS),
} satisfies OutboxHandlerRegistry
