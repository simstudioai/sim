import { z } from 'zod'
import { dispatchBackgroundTask } from '@/lib/core/async-jobs/background-task'
import { deferOutboxHandler, type OutboxHandlerRegistry } from '@/lib/core/outbox/service'
import { MEETING_SUMMARY_EVENT, MEETING_SUMMARY_TASK_ID } from '@/lib/meetings/summary/event'
import { awaitsSummary, failSummary } from '@/lib/meetings/summary/store'
import type { meetingSummaryTask } from '@/background/meeting-summary'

const payloadSchema = z.object({ meetingId: z.string().min(1) })

/** Longer than a run and its retries take, so a run still going is never started again. */
const CHECK_BACK_AFTER_MS = 20 * 60_000

/**
 * Starts the summary, then checks back: a run that died without a trace leaves the meeting
 * `processing`, and is started again until the event runs out of attempts.
 */
export const meetingSummaryOutboxHandlers = {
  [MEETING_SUMMARY_EVENT]: async (payload, context) => {
    const { meetingId } = payloadSchema.parse(payload)
    if (!(await awaitsSummary(meetingId))) return
    if (context.attempts + 1 >= context.maxAttempts) {
      await failSummary(meetingId, 'never_finished')
      return
    }
    await dispatchBackgroundTask<typeof meetingSummaryTask>(
      MEETING_SUMMARY_TASK_ID,
      { meetingId },
      {
        runInProcess: async () => {
          const { summarizeMeeting } = await import('@/lib/meetings/summary/run')
          await summarizeMeeting(meetingId, { lastAttempt: true })
        },
        trigger: { idempotencyKey: `${context.eventId}:${context.attempts}` },
      }
    )
    return deferOutboxHandler('Waiting for the meeting summary', CHECK_BACK_AFTER_MS)
  },
} satisfies OutboxHandlerRegistry
