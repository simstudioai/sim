import { updateAdminOrganizationMemberWorkspaces } from '@/lib/admin/organizations/settings'
import { adminV1UpdateOrganizationMemberWorkspacesContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

/** Turns an organization's member workspaces on or off; on also backfills existing members. */
export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateOrganizationMemberWorkspacesContract,
  operation: updateAdminOrganizationMemberWorkspaces.operation,
  useCase: updateAdminOrganizationMemberWorkspaces,
  errorPolicy: adminErrorPolicy('Failed to update member workspaces'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, enabled: body.enabled }),
})
