import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import {
  needsInvitationApproval,
  readInvitationApproval,
} from '@/lib/access-requests/invitation-approval'
import { isAccessRequestEnabled } from '@/lib/access-requests/settings'
import { managesOwnPersonalKeys } from '@/lib/api-key/application/own-keys'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application/authorized-workspace-use-case'
import { applyAccessGrants } from '@/lib/permission-groups/access-grants'
import { permissionGroupWorkspaceOperations } from '@/lib/permission-groups/application/operations'
import { principalSubject } from '@/lib/permission-groups/governed-subject'
import { loadGroupAndGrants } from '@/lib/permission-groups/place-access.server'
import {
  isOrganizationPermissionRegimeActive,
  resolveWorkspaceGroup,
} from '@/lib/permission-groups/resolve.server'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { isOrganizationAdminOrOwner } from '@/lib/workspaces/permissions/utils'

export const readUserPermissionConfig = defineAuthorizedWorkspaceUseCase({
  operation: permissionGroupWorkspaceOperations.readUserConfig,
  resolveContext: ({ input }: { input: { workspaceId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: { delegation: { audience: 'sim:settings', isWithinScope: () => true } },
  execute: async ({ principal, context }) => {
    const userId = requirePrincipalSubjectUserId(principal)
    const viewer = principalSubject(principal, userId)
    const organizationId = context.workspaceOrganizationId
    const [isOrgAdmin, entitled] = organizationId
      ? await Promise.all([
          isOrganizationAdminOrOwner(userId, organizationId),
          isOrganizationPermissionRegimeActive(organizationId),
        ])
      : [false, false]
    const [resolved, grantItems] = !(organizationId && entitled)
      ? [null, []]
      : viewer.isActing
        ? await loadGroupAndGrants(userId, organizationId, context.workspaceId)
        : [await resolveWorkspaceGroup(organizationId, context.workspaceId), []]
    const config = applyAccessGrants(resolved?.config ?? null, grantItems).config

    const [managesPersonalApiKeys, invitationApproval] = await Promise.all([
      organizationId && config?.hideApiKeysTab
        ? managesOwnPersonalKeys(viewer, organizationId)
        : true,
      readViewerInvitationApproval(
        userId,
        context.workspaceId,
        config?.invitationApproval === 'required'
      ),
    ])

    return {
      managesPersonalApiKeys,
      invitationApproval,
      permissionGroupId: resolved?.permissionGroupId ?? null,
      groupName: resolved?.groupName ?? null,
      config,
      entitled,
      organizationId,
      isOrgAdmin,
    }
  },
})

/**
 * How invitation approval applies to the viewer's invitations here: `unavailable` when they need
 * approval while their organization has access requests turned off, so every invitation of theirs
 * would fail.
 */
async function readViewerInvitationApproval(
  userId: string,
  workspaceId: string,
  groupAsksForApproval: boolean
): Promise<'none' | 'required' | 'unavailable'> {
  if (!groupAsksForApproval) return 'none'
  const approval = await readInvitationApproval(userId, workspaceId)
  if (!approval.organizationId || !approval.groupRequires) return 'none'
  if (!needsInvitationApproval(approval)) return 'required'
  return (await isAccessRequestEnabled(approval.organizationId)) ? 'required' : 'unavailable'
}
