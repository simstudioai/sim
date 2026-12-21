import { v2GetOrganizationSearchRequestsContract } from '@/lib/api/contracts/v2/organization-usage'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationUsageErrorPolicy } from '@/lib/api/server/routes/organization-usage'
import { getOrganizationSearchRequests } from '@/ee/organization-usage/application/get-organization-search-requests'
import { PUBLIC_ORGANIZATION_USAGE_MAX_WINDOW_DAYS } from '@/ee/organization-usage/application/limits'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

export const GET = defineV2JsonRoute({
  contract: v2GetOrganizationSearchRequestsContract,
  operation: organizationUsageOperations.readSearchRequests,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationUsageErrorPolicy,
  mapInput: ({ params, query }) => ({
    ...params,
    ...query,
    startDate: query.startDate ? new Date(query.startDate) : undefined,
    endDate: query.endDate ? new Date(query.endDate) : undefined,
    maxWindowDays: PUBLIC_ORGANIZATION_USAGE_MAX_WINDOW_DAYS,
  }),
  useCase: getOrganizationSearchRequests,
  present: (data) => ({ data }),
})
