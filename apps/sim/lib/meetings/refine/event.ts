import { z } from 'zod'

export const MEETING_REFINE_EVENT = 'meetings.refine'

export const MEETING_REFINE_TASK_ID = 'meetings-refine'

/** Bills one track's second transcription, once it is used. */
export const MEETING_BATCH_USAGE_EVENT = 'meeting.batch-usage'

/**
 * Transcribes one capture again from its audio, before the summary it holds back. It acts only
 * while `summaryRequestId` is still the summary the meeting waits for.
 */
export const refineRequestSchema = z.object({
  meetingId: z.string().min(1),
  capture: z.number().int(),
  summaryRequestId: z.string().min(1),
})
export type RefineRequest = z.output<typeof refineRequestSchema>
