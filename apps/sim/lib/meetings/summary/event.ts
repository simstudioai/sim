import { z } from 'zod'

export const MEETING_SUMMARY_EVENT = 'meetings.summarize'

export const MEETING_SUMMARY_TASK_ID = 'meetings-summarize'

/**
 * A summary of one ending of a meeting. Resuming and stopping it again makes another ending, and
 * one ending can be asked about again, so each request has its own `id`.
 */
export const summaryRequestSchema = z.object({
  id: z.string().min(1),
  meetingId: z.string().min(1),
  capture: z.number().int(),
  endedAt: z.iso.datetime(),
})
export type SummaryRequest = z.output<typeof summaryRequestSchema>
