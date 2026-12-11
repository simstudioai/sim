import { getMeetingRecordingPolicyContract } from '@/lib/api/contracts/meeting-settings'
import { meetingRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getMeetingRecordingPolicy } from '@/lib/meetings/application/settings'

export const GET = defineInternalJsonRoute({
  ...meetingRoutePolicy,
  contract: getMeetingRecordingPolicyContract,
  operation: getMeetingRecordingPolicy.operation,
  useCase: getMeetingRecordingPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: (policy) => ({ policy }),
})
