import { v2TryCustomSearchSourceSetupContract } from '@/lib/api/contracts/v2/custom-search-sources'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { customSourceSearchOperations } from '@/ee/sim-search/application/custom-source-operations'
import { tryCustomSourceSearch } from '@/ee/sim-search/application/custom-source-search'

export const POST = defineV2JsonRoute({
  contract: v2TryCustomSearchSourceSetupContract,
  operation: customSourceSearchOperations.try,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: tryCustomSourceSearch,
  present: (data) => ({ data }),
})
