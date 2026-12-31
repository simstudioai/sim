import { getOrganizationActivityBreakdownContract } from '@/lib/api/contracts/organization-activity'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { organizationUsageErrorPolicy } from '@/app/api/organizations/[id]/usage/error-policy'
import { getOrganizationActivityBreakdown } from '@/ee/organization-usage/application/get-organization-activity'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

export const dynamic = 'force-dynamic'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationActivityBreakdownContract,
  auth: internalSessionAuth,
  operation: organizationUsageOperations.readActivityBreakdown,
  rateLimit: internalRateLimits.user({
    bucketName: 'organization-activity',
  }),
  errorPolicy: organizationUsageErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, query }) => ({
    ...query,
    organizationId: params.id,
    startDate: query.startDate ? new Date(query.startDate) : undefined,
    endDate: query.endDate ? new Date(query.endDate) : undefined,
  }),
  useCase: getOrganizationActivityBreakdown,
  present: (result) => result,
})
