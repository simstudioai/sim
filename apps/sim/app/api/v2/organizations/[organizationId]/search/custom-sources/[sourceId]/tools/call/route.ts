import { v2CallCustomSearchSourceToolContract } from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { customSourceSearchOperations } from '@/ee/sim-search/application/custom-source-operations'
import { callCustomSourceTool } from '@/ee/sim-search/application/custom-source-search'

export const POST = defineV2JsonRoute({
  contract: v2CallCustomSearchSourceToolContract,
  operation: customSourceSearchOperations.callTool,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: callCustomSourceTool,
  present: (data) => ({ data }),
})
