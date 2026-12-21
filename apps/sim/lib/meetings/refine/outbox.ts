import { isTriggerAvailable } from '@/lib/core/config/trigger-availability'
import {
  deferOutboxHandler,
  type OutboxHandlerRegistry,
  withOutboxHandlerTimeout,
} from '@/lib/core/outbox/service'
import { REFINE_BACKSTOP_MS } from '@/lib/meetings/refine/constants'
import {
  MEETING_REFINE_EVENT,
  MEETING_REFINE_TASK_ID,
  refineRequestSchema,
} from '@/lib/meetings/refine/event'
import type { meetingRefineTask } from '@/background/meeting-refine'

/** Past the backstop, by when the run has ended the request unless it never ran. */
const CHECK_BACK_AFTER_MS = REFINE_BACKSTOP_MS + 5 * 60_000
/** A run that has not started by then expires, and the check-back gives up on it. */
const RUN_TTL = '15m'
/** Longer than one attempt takes in this process, whose transcription calls stop at seven minutes. */
const HANDLER_TIMEOUT_MS = 540_000

/**
 * Where Trigger.dev is available, transcribes the capture again there, once, and checks back: a
 * request still unfinished then was never run, or the run could not be started, so it is given up
 * on, which asks for the summary. Elsewhere it runs here, one attempt at a time.
 */
export const meetingRefineOutboxHandlers = {
  [MEETING_REFINE_EVENT]: withOutboxHandlerTimeout(async (payload, context) => {
    const request = refineRequestSchema.parse(payload)
    const { abandonRefinement, awaitsRefinement, refineOrAbandon } =
      await import('@/lib/meetings/refine/run')
    if (!isTriggerAvailable()) {
      await refineOrAbandon(request, context.attempts + 1 >= context.maxAttempts)
      return
    }
    if (context.attempts > 0) {
      if (await awaitsRefinement(request)) await abandonRefinement(request, 'never_finished')
      return
    }
    // Every track reported unusable.
    if (!(await awaitsRefinement(request))) {
      await abandonRefinement(request, 'nothing_to_transcribe')
      return
    }
    const [{ tasks }, { resolveTriggerRegion }] = await Promise.all([
      import('@trigger.dev/sdk'),
      import('@/lib/core/async-jobs/region'),
    ])
    await tasks.trigger<typeof meetingRefineTask>(MEETING_REFINE_TASK_ID, request, {
      idempotencyKey: context.eventId,
      tags: [`refineRequest:${request.summaryRequestId}`],
      ttl: RUN_TTL,
      region: await resolveTriggerRegion(),
    })
    return deferOutboxHandler('Waiting for the second transcription', CHECK_BACK_AFTER_MS)
  }, HANDLER_TIMEOUT_MS),
} satisfies OutboxHandlerRegistry
