import { defineRouteContract } from '@/lib/api/contracts'
import { meetingParams, meetingResponse } from '@/lib/api/contracts/meetings'

export const retryMeetingSummaryContract = defineRouteContract({
  method: 'POST',
  path: '/api/organizations/[id]/meetings/[meetingId]/summary/retry',
  params: meetingParams,
  response: meetingResponse,
})
