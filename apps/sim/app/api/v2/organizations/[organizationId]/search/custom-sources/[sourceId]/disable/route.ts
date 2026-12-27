import { v2DisableCustomSearchSourceContract } from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'
import { setOrganizationCustomSourceOn } from '@/ee/sim-search/application/custom-sources'

export const POST = defineV2JsonRoute({
  contract: v2DisableCustomSearchSourceContract,
  operation: customSourceOperations.setOn,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => ({ ...params, on: false }),
  useCase: setOrganizationCustomSourceOn,
  present: (_, { params }) => ({ data: { id: params.sourceId, status: 'off' as const } }),
})
