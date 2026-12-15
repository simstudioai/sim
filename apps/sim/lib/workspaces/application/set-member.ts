import type { PermissionType } from '@sim/platform-authz/workspace'
import type { V2RequestContext } from '@/lib/api/contracts/v2/request-context'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { workspaceMemberOperations } from '@/lib/workspaces/application/operations'
import {
  setWorkspaceMembership,
  type WorkspaceMembershipAuthority,
} from '@/lib/workspaces/permissions/membership-store'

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
 * record commit together; see `setWorkspaceMembershipTx` for every refusal.
 */
export const setWorkspaceMember = defineAuthorizedWorkspaceUseCase({
  operation: workspaceMemberOperations.set,
  resolveContext: ({ input }: { input: SetWorkspaceMemberInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  async execute({ principal, input, context, request }) {
    /** Authorization required an organization for every principal this operation admits. */
    const organizationId = context.workspaceOrganizationId
    if (!organizationId) throw new Error('Workspace membership requires an organization')
    const authority: WorkspaceMembershipAuthority =
      principal.kind === 'organization_api_key'
        ? { kind: 'organization', organizationId }
        : { kind: 'organization_admin', organizationId, userId: principal.userId }
    return setWorkspaceMembership({
      workspaceId: context.workspaceId,
      userId: input.userId,
      role: input.role,
      authority,
      audit: { operation: workspaceMemberOperations.set, principal, request },
      requestContext: input.context,
    })
  },
})
