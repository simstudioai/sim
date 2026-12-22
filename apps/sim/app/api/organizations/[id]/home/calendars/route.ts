import { getOrganizationHomeCalendarsContract } from '@/lib/api/contracts/organization-home'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  listOrganizationHomeCalendars,
  organizationHomeOperations,
} from '@/lib/organizations/application/home-widgets'
import { createCredentialGroupInternalErrorPolicy } from '@/app/api/workspaces/[id]/credential-groups/error-policy'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationHomeCalendarsContract,
  auth: internalSessionAuth,
  operation: organizationHomeOperations.listCalendars,
  rateLimit: internalRateLimits.user({
    bucketName: 'organization-home-calendars',
    config: { maxTokens: 20, refillRate: 20, refillIntervalMs: 60_000 },
  }),
  errorPolicy: createCredentialGroupInternalErrorPolicy(
    'Failed to load calendars',
    'Organization not found'
  ),
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listOrganizationHomeCalendars,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
