import { getForkLineageContract } from '@/lib/api/contracts/workspace-fork'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalForkErrorPolicy } from '@/lib/workspace-forking/api/route-policies'
import { forkOperations } from '@/lib/workspace-forking/application/operations'
import { getWorkspaceForkLineageDetails } from '@/ee/workspace-forking/application/lineage-details'

export const GET = defineInternalJsonRoute({
  contract: getForkLineageContract,
  auth: internalSessionAuth,
  operation: forkOperations.discover,
  rateLimit: internalRateLimits.none({ reason: 'Preserve existing internal fork request policy' }),
  errorPolicy: internalForkErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id }),
  useCase: getWorkspaceForkLineageDetails,
  present: (result) => result,
})
