import { getOrganizationUsageCalendarContract } from '@/lib/api/contracts/organization-usage'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { organizationUsageErrorPolicy } from '@/app/api/organizations/[id]/usage/error-policy'
import { getOrganizationUsageCalendar } from '@/ee/organization-usage/application/get-organization-usage-calendar'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

export const dynamic = 'force-dynamic'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationUsageCalendarContract,
  auth: internalSessionAuth,
  operation: organizationUsageOperations.readCalendar,
  rateLimit: internalRateLimits.none({
    reason:
      'Authenticated org-admin settings read, gated on enterprise entitlement and billing authority',
  }),
  errorPolicy: organizationUsageErrorPolicy,
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    workspaceId: query.workspaceId,
    timezone: query.timezone,
  }),
  useCase: getOrganizationUsageCalendar,
  present: (result) => result,
})
