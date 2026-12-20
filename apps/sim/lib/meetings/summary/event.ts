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
  /**
   * An earlier run was already given up for notes that changed under it. This one is kept whatever
   * the notes do, or someone who goes on writing would have the meeting summarized without end.
   */
  isNotesRerun: z.boolean().optional(),
  /**
   * The version of the summary its owner asked to have written over, edits and all. An edit saved
   * after the request makes a newer version, which is kept.
   */
  replacesVersion: z.number().int().optional(),
})
export type SummaryRequest = z.output<typeof summaryRequestSchema>
