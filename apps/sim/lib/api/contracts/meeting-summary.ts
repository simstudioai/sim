import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import { meetingParams, meetingResponse } from '@/lib/api/contracts/meetings'

/** Writes a meeting's summary again, whether it failed or is ready. */
export const retryMeetingSummaryContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/summary/retry',
  params: meetingParams,
  /** Optional, as pages loaded before it send none. */
  body: z
    .object({
      /** Writes over a summary its owner edited, which otherwise stays as they left it. */
      replaceEdits: z.boolean(),
    })
    .optional(),
  response: meetingResponse,
})
