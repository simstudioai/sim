import { updateAdminOrganizationSessionPolicy } from '@/lib/admin/organizations/settings'
import { adminV1UpdateOrganizationSessionPolicyContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

/**
 * Sets an organization's session policy so a self-hosted deployment can provision it from its own
 * configuration management.
 */
export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateOrganizationSessionPolicyContract,
  operation: updateAdminOrganizationSessionPolicy.operation,
  useCase: updateAdminOrganizationSessionPolicy,
  errorPolicy: adminErrorPolicy('Failed to update session policy'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, policy: body }),
})
