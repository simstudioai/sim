import { retryMeetingSummaryContract } from '@/lib/api/contracts/meeting-summary'
import { meetingRoutePolicy, presentMeeting } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { retryMeetingSummary } from '@/lib/meetings/application/summary'

export const POST = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: retryMeetingSummaryContract,
  operation: retryMeetingSummary.operation,
  useCase: retryMeetingSummary,
  mapInput: ({ params }) => ({ organizationId: params.id, meetingId: params.meetingId }),
  present: presentMeeting,
})
