import { v2UpdateCustomSearchSourceToolsContract } from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { sortOrganizationCustomSourceTools } from '@/ee/sim-search/application/custom-sources'

export const PATCH = defineV2JsonRoute({
  contract: v2UpdateCustomSearchSourceToolsContract,
  operation: customSourceOperations.sortTools,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: sortOrganizationCustomSourceTools,
  present: ({ changed }, { params }) => ({ data: { id: params.sourceId, changed } }),
})
