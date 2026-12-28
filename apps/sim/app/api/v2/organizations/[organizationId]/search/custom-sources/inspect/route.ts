import { v2InspectCustomSearchSourceContract } from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/redirect-url'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { inspectOrganizationCustomSource } from '@/ee/sim-search/application/custom-sources'

export const POST = defineV2JsonRoute({
  contract: v2InspectCustomSearchSourceContract,
  operation: customSourceOperations.inspect,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: inspectOrganizationCustomSource,
  present: (inspection) => ({ data: { ...inspection, redirectUrl: getMcpOauthRedirectUrl() } }),
})
