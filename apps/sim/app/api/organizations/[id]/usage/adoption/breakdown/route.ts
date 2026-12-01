import { getOrganizationAdoptionBreakdownContract } from '@/lib/api/contracts/organization-adoption'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { getOrganizationAdoptionBreakdown } from '@/lib/billing/application/organization-usage/get-organization-adoption'
import { organizationUsageOperations } from '@/lib/billing/application/organization-usage/operations'
import { organizationUsageErrorPolicy } from '@/app/api/organizations/[id]/usage/error-policy'

export const dynamic = 'force-dynamic'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationAdoptionBreakdownContract,
  auth: internalSessionAuth,
  operation: organizationUsageOperations.readAdoption,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-adoption' }),
  errorPolicy: organizationUsageErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, query }) => ({
    ...query,
    organizationId: params.id,
    startDate: query.startDate ? new Date(query.startDate) : undefined,
    endDate: query.endDate ? new Date(query.endDate) : undefined,
  }),
  useCase: getOrganizationAdoptionBreakdown,
  present: (result) => result,
})
