import { task } from '@trigger.dev/sdk'
import { MEETING_REFINE_TASK_ID, type RefineRequest } from '@/lib/meetings/refine/event'
import { refineOrAbandon } from '@/lib/meetings/refine/run'

const MAX_ATTEMPTS = 2

export const meetingRefineTask = task({
  id: MEETING_REFINE_TASK_ID,
  /** Up to two tracks of up to three hours each, transcribed at once, within the backstop. */
  maxDuration: 900,
  retry: { maxAttempts: MAX_ATTEMPTS, minTimeoutInMs: 15_000, factor: 2 },
  queue: { name: MEETING_REFINE_TASK_ID, concurrencyLimit: 20 },
  run: (request: RefineRequest, { ctx }) =>
    refineOrAbandon(request, ctx.attempt.number >= MAX_ATTEMPTS),
})
