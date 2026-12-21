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
/** A run that has not started by then expires. */
const RUN_TTL = '15m'
/** Longer than one attempt takes in this process, whose transcription calls stop at seven minutes. */
const HANDLER_TIMEOUT_MS = 540_000

/**
 * Where Trigger.dev is available, transcribes the capture again there and checks back. A request
 * still unfinished on a later attempt is asked for again under the same key, which starts nothing
 * twice, and the last attempt gives up on it, which asks for the summary. Elsewhere it runs here,
 * one attempt at a time.
 */
export const meetingRefineOutboxHandlers = {
  [MEETING_REFINE_EVENT]: withOutboxHandlerTimeout(async (payload, context) => {
    const request = refineRequestSchema.parse(payload)
    const lastAttempt = context.attempts + 1 >= context.maxAttempts
    const { abandonRefinement, awaitsRefinement, refineOrAbandon } =
      await import('@/lib/meetings/refine/run')
    if (!isTriggerAvailable()) {
      await refineOrAbandon(request, lastAttempt)
      return
    }
    if (!(await awaitsRefinement(request))) {
      // Before any start, every track was reported unusable; after one, its run is done.
      if (context.attempts === 0) await abandonRefinement(request, 'nothing_to_transcribe')
      return
    }
    if (lastAttempt) {
      await abandonRefinement(request, 'never_finished')
      return
    }
    const [{ idempotencyKeys, tasks }, { resolveTriggerRegion }] = await Promise.all([
      import('@trigger.dev/sdk'),
      import('@/lib/core/async-jobs/region'),
    ])
    await tasks.trigger<typeof meetingRefineTask>(MEETING_REFINE_TASK_ID, request, {
      // Each pass of the outbox is a run of its own, which a plain key would count only within.
      idempotencyKey: await idempotencyKeys.create(context.eventId, { scope: 'global' }),
      tags: [`refineRequest:${request.summaryRequestId}`],
      ttl: RUN_TTL,
      region: await resolveTriggerRegion(),
    })
    return deferOutboxHandler('Waiting for the second transcription', CHECK_BACK_AFTER_MS)
  }, HANDLER_TIMEOUT_MS),
} satisfies OutboxHandlerRegistry
