import { getOrganizationSearchRequestsContract } from '@/lib/api/contracts/organization-usage'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { organizationUsageErrorPolicy } from '@/app/api/organizations/[id]/usage/error-policy'
import { getOrganizationSearchRequests } from '@/ee/organization-usage/application/get-organization-search-requests'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

export const dynamic = 'force-dynamic'

const MAX_ROWS = 100

export const GET = defineInternalJsonRoute({
  contract: getOrganizationSearchRequestsContract,
  auth: internalSessionAuth,
  operation: organizationUsageOperations.readSearchRequests,
  rateLimit: internalRateLimits.none({
    reason:
      'Authenticated org-admin settings read, gated on enterprise entitlement and billing authority',
  }),
  errorPolicy: organizationUsageErrorPolicy,
  mapInput: ({ params, query }) => ({
    ...query,
    organizationId: params.id,
    startDate: query.startDate ? new Date(query.startDate) : undefined,
    endDate: query.endDate ? new Date(query.endDate) : undefined,
    limit: MAX_ROWS,
  }),
  useCase: getOrganizationSearchRequests,
  present: (result) => result,
})
