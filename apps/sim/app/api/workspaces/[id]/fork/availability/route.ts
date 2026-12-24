import { getForkAvailabilityContract } from '@/lib/api/contracts/workspace-fork'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalForkErrorPolicy } from '@/lib/workspace-forking/api/route-policies'
import { getWorkspaceForkAvailability } from '@/lib/workspace-forking/application/availability'
import { forkOperations } from '@/lib/workspace-forking/application/operations'

export const GET = defineInternalJsonRoute({
  contract: getForkAvailabilityContract,
  auth: internalSessionAuth,
  operation: forkOperations.discover,
  rateLimit: internalRateLimits.none({ reason: 'Preserve existing internal fork request policy' }),
  errorPolicy: internalForkErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id }),
  useCase: getWorkspaceForkAvailability,
  present: (result) => result,
})
