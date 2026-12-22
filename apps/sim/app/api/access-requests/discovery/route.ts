import { accessRequestOperations } from '@/lib/access-requests/application/operations'
import { discoverAccessRequests } from '@/lib/access-requests/application/requests'
import { discoverAccessRequestsContract } from '@/lib/api/contracts/access-requests'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  contract: discoverAccessRequestsContract,
  auth: internalSessionAuth,
  operation: accessRequestOperations.discover,
  rateLimit: internalRateLimits.user({
    bucketName: 'access-requests:read',
    config: { maxTokens: 120, refillRate: 60, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: discoverAccessRequests,
})
