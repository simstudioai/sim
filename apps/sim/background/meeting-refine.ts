import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { task } from '@trigger.dev/sdk'
import { MEETING_REFINE_TASK_ID, type RefineRequest } from '@/lib/meetings/refine/event'
import { abandonRefinement, refineMeeting } from '@/lib/meetings/refine/run'

const logger = createLogger('MeetingRefineTask')

const MAX_ATTEMPTS = 2

export const meetingRefineTask = task({
  id: MEETING_REFINE_TASK_ID,
  /** Up to two tracks of up to three hours each, transcribed at once, within the backstop. */
  maxDuration: 900,
  retry: { maxAttempts: MAX_ATTEMPTS, minTimeoutInMs: 15_000, factor: 2 },
  queue: { name: MEETING_REFINE_TASK_ID, concurrencyLimit: 20 },
  run: async (request: RefineRequest, { ctx }) => {
    const lastAttempt = ctx.attempt.number >= MAX_ATTEMPTS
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
  },
})
