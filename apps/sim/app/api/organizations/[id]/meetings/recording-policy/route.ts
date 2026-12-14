import { getMeetingRecordingPolicyContract } from '@/lib/api/contracts/meeting-settings'
import { meetingReadRoutePolicy } from '@/lib/api/server/meeting-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getMeetingRecordingPolicy } from '@/lib/meetings/application/settings'

export const GET = defineInternalJsonRoute({
  ...meetingReadRoutePolicy,
  contract: getMeetingRecordingPolicyContract,
  operation: getMeetingRecordingPolicy.operation,
  useCase: getMeetingRecordingPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: (policy) => ({ policy }),
})
