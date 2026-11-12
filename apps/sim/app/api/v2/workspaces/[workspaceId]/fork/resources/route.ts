import { v2ListWorkspaceForkResourcesContract } from '@/lib/api/contracts/v2/workspace-fork'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2ForkErrorPolicy } from '@/lib/workspace-forking/api/route-policies'
import { listWorkspaceForkResources } from '@/lib/workspace-forking/application/discovery'
import { forkOperations } from '@/lib/workspace-forking/application/operations'

export const GET = defineV2JsonRoute({
  contract: v2ListWorkspaceForkResourcesContract,
  auth: v2ApiKeyAuth,
  operation: forkOperations.discover,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2ForkErrorPolicy,
  mapInput: ({ params, query }) => ({ ...params, ...query }),
  useCase: listWorkspaceForkResources,
  present: ({ items, nextCursor }) => ({ data: items, nextCursor }),
})
