import { v2DescribeCustomSearchSourceToolsContract } from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { customSourceSearchOperations } from '@/ee/sim-search/application/custom-source-operations'
import { describeCustomSourceTools } from '@/ee/sim-search/application/custom-source-search'

export const POST = defineV2JsonRoute({
  contract: v2DescribeCustomSearchSourceToolsContract,
  operation: customSourceSearchOperations.describeTools,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: describeCustomSourceTools,
  present: (data) => ({ data }),
})
