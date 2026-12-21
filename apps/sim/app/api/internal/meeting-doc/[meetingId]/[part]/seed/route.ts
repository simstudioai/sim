import { meetingDocSeedContract } from '@/lib/api/contracts/meeting-doc'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
} from '@/lib/api/server/routes'
import { realtimeMeetingDocAuth } from '@/lib/auth/realtime-meeting-delegation'
import { buildMeetingDocSeed } from '@/lib/meetings/application/documents'

export const POST = defineInternalJsonRoute({
  contract: meetingDocSeedContract,
  operation: buildMeetingDocSeed.operation,
  auth: realtimeMeetingDocAuth,
  rateLimit: internalRateLimits.none({
    reason: 'Authenticated realtime relay; socket frame admission bounds collaborative traffic',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }, { principal }) => ({
    ...params,
    organizationId: principal.organizationId,
  }),
  useCase: buildMeetingDocSeed,
  present: ({ update, version }) => ({
    update: Buffer.from(update).toString('base64'),
    version,
  }),
})
