import { v2StartSearchSourceDiscoveryContract } from '@/lib/api/contracts/v2/search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { searchSourceOperations } from '@/lib/knowledge/application/operations'
import { startSourceDiscovery } from '@/lib/knowledge/application/source-discovery'

export const POST = defineV2JsonRoute({
  contract: v2StartSearchSourceDiscoveryContract,
  operation: searchSourceOperations.startDiscovery,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: startSourceDiscovery,
  present: (data) => ({ data }),
})
