import { v2GetWorkspaceForkAvailabilityContract } from '@/lib/api/contracts/v2/workspace-fork'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2ForkErrorPolicy } from '@/lib/workspace-forking/api/route-policies'
import { getWorkspaceForkAvailability } from '@/lib/workspace-forking/application/availability'
import { forkOperations } from '@/lib/workspace-forking/application/operations'

export const GET = defineV2JsonRoute({
  contract: v2GetWorkspaceForkAvailabilityContract,
  auth: v2ApiKeyAuth,
  operation: forkOperations.discover,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2ForkErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getWorkspaceForkAvailability,
  present: (result) => ({ data: result }),
})
