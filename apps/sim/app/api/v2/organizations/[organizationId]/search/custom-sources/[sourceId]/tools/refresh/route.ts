import { v2RefreshCustomSearchSourceToolsContract } from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { refreshOrganizationCustomSourceTools } from '@/ee/sim-search/application/custom-sources'

export const POST = defineV2JsonRoute({
  contract: v2RefreshCustomSearchSourceToolsContract,
  operation: customSourceOperations.refreshTools,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: refreshOrganizationCustomSourceTools,
  present: (_, { params }) => ({ data: { id: params.sourceId, refreshed: true as const } }),
})
