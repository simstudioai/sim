import { getOrganizationHomeCalendarsContract } from '@/lib/api/contracts/organization-home'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { createCredentialGroupInternalErrorPolicy } from '@/lib/api/server/routes/credential-groups'
import {
  listOrganizationHomeCalendars,
  organizationHomeOperations,
} from '@/lib/organizations/application/home-widgets'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationHomeCalendarsContract,
  auth: internalSessionAuth,
  operation: organizationHomeOperations.listCalendars,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-home-calendars' }),
  errorPolicy: createCredentialGroupInternalErrorPolicy(
    'Failed to load calendars',
    'Organization not found'
  ),
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listOrganizationHomeCalendars,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
