import type { PermissionType } from '@sim/platform-authz/workspace'
import type { V2RequestContext } from '@/lib/api/contracts/v2/request-context'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrganizationAdminRequiredError } from '@/lib/core/application/organization-role'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { workspaceMembershipActor } from '@/lib/workspaces/application/membership-actor'
import { workspaceMemberOperations } from '@/lib/workspaces/application/operations'
import { setWorkspaceMembership } from '@/lib/workspaces/permissions/membership-store'

export interface SetWorkspaceMemberInput {
  workspaceId: string
  userId: string
  role: PermissionType
  context?: V2RequestContext
}

/**
 * Sets a member of the workspace's organization to exactly `role` in the
 * workspace, adding them without an invitation or email when they have no
 * access yet. Repeating it changes and records nothing. The change and its audit
 * record commit together.
 */
export const setWorkspaceMember = defineAuthorizedWorkspaceUseCase({
  operation: workspaceMemberOperations.set,
  resolveContext: ({ input }: { input: SetWorkspaceMemberInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  async execute({ principal, input, context, request }) {
    /** Only an organization's owners, admins, or key can set access; a workspace outside one has neither. */
    const organizationId = context.workspaceOrganizationId
    if (!organizationId) throw new OrganizationAdminRequiredError()
    return setWorkspaceMembership({
      workspaceId: context.workspaceId,
      organizationId,
      userId: input.userId,
      role: input.role,
      actor: workspaceMembershipActor(principal),
      audit: { operation: workspaceMemberOperations.set, principal, request },
      requestContext: input.context,
    })
  },
})
