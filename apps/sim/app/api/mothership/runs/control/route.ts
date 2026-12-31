import { readRunControlContract } from '@/lib/api/contracts/mothership-run-control'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
} from '@/lib/api/server/routes'
import { internalCopilotAuth } from '@/lib/mothership/auth/internal'
import {
  readRunControl,
  readRunControlOperation,
  RUN_CONTROL_AUDIENCE,
} from '@/lib/mothership/request/application/read-control'

export const POST = defineInternalJsonRoute({
  contract: readRunControlContract,
  auth: internalCopilotAuth(RUN_CONTROL_AUDIENCE, { organization: true }),
  operation: readRunControlOperation,
  rateLimit: internalRateLimits.none({
    reason: 'Worker reconciles durable cancellation for its own run.',
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: readRunControl,
})
