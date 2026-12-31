import { task } from '@trigger.dev/sdk'
import { MEETING_SUMMARY_TASK_ID, type SummaryRequest } from '@/lib/meetings/summary/event'
import { summarizeMeeting } from '@/lib/meetings/summary/run'

const MAX_ATTEMPTS = 3

export const meetingSummaryTask = task({
  id: MEETING_SUMMARY_TASK_ID,
  maxDuration: 300,
  /** A run uses about 0.5 GB, all of the default machine's memory. */
  machine: 'medium-1x',
  retry: { maxAttempts: MAX_ATTEMPTS, minTimeoutInMs: 15_000, factor: 2 },
  queue: { name: MEETING_SUMMARY_TASK_ID, concurrencyLimit: 20 },
  run: (request: SummaryRequest, { ctx }) =>
    summarizeMeeting(request, { lastAttempt: ctx.attempt.number >= MAX_ATTEMPTS }),
})
