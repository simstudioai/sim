import { v2GetSearchSourceDiscoveryContract } from '@/lib/api/contracts/v2/search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { searchSourceOperations } from '@/lib/knowledge/application/operations'
import { readSourceDiscovery } from '@/lib/knowledge/application/source-discovery'

export const GET = defineV2JsonRoute({
  contract: v2GetSearchSourceDiscoveryContract,
  operation: searchSourceOperations.readDiscovery,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: readSourceDiscovery,
  present: (data) => ({ data }),
})
