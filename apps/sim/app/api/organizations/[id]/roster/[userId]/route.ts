import { getOrganizationRosterMemberContract } from '@/lib/api/contracts/organization'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  readOrganizationRosterMember,
  readOrganizationRosterMemberOperation,
} from '@/lib/organizations/application/member-roster'

export const GET = defineInternalJsonRoute({
  contract: getOrganizationRosterMemberContract,
  auth: internalSessionAuth,
  operation: readOrganizationRosterMemberOperation,
  rateLimit: internalRateLimits.none({
    reason: 'Reads one person under the session-authenticated organization roster read policy',
  }),
  errorPolicy: {
    project(error) {
      if (error instanceof OrganizationMembershipNotFoundError)
        return { status: 403, body: { error: 'Forbidden - Not a member of this organization' } }
      if (error instanceof OrchestrationError && error.code === 'not_found')
        return { status: 404, body: { error: error.message } }
      if (error instanceof OrchestrationError && error.code === 'forbidden')
        return { status: 403, body: { error: error.message } }
      return null
    },
    unhandled: () => ({ status: 500, body: { error: 'Failed to fetch organization member' } }),
  },
  mapInput: ({ params }) => ({ organizationId: params.id, userId: params.userId }),
  useCase: readOrganizationRosterMember,
  present: (data) => ({ success: true, data }),
})
