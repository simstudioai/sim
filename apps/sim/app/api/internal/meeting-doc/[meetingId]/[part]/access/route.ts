import { meetingDocAccessContract } from '@/lib/api/contracts/meeting-doc'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
} from '@/lib/api/server/routes'
import { realtimeMeetingDocAuth } from '@/lib/auth/realtime-meeting-delegation'
import { getMeetingDocAccess } from '@/lib/meetings/application/documents'

export const POST = defineInternalJsonRoute({
  contract: meetingDocAccessContract,
  operation: getMeetingDocAccess.operation,
  auth: realtimeMeetingDocAuth,
  rateLimit: internalRateLimits.none({
    reason: 'Authenticated realtime relay; socket frame admission bounds collaborative traffic',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }, { principal }) => ({
    ...params,
    organizationId: principal.organizationId,
  }),
  useCase: getMeetingDocAccess,
})
