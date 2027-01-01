import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import {
  needsInvitationApproval,
  readInvitationApproval,
} from '@/lib/access-requests/invitation-approval'
import { isAccessRequestEnabled } from '@/lib/access-requests/settings'
import { managesOwnPersonalKeys } from '@/lib/api-key/application/own-keys'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application/authorized-workspace-use-case'
import {
  type ApplicableAccessGrantItem,
  applyAccessGrants,
} from '@/lib/permission-groups/access-grants'
import { parseAccessItemKey } from '@/lib/permission-groups/access-items'
import { permissionGroupWorkspaceOperations } from '@/lib/permission-groups/application/operations'
import { isForAutomatedRunsOnly } from '@/lib/permission-groups/block-access'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import {
  isOrganizationPermissionRegimeActive,
  loadGroupAndGrants,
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
    const organizationId = context.workspaceOrganizationId
    const [isOrgAdmin, entitled] = organizationId
      ? await Promise.all([
          isOrganizationAdminOrOwner(userId, organizationId),
          isOrganizationPermissionRegimeActive(organizationId),
        ])
      : [false, false]
    const holdsGrants = principalHoldsGrants(principal, userId)
    const { group: resolved, grantItems } =
      organizationId && entitled
        ? await loadGroupAndGrants(holdsGrants ? userId : null, organizationId, context.workspaceId)
        : { group: null, grantItems: [] }
    const config = applyAccessGrants(
      resolved?.config ?? null,
      grantItems.filter(worksWhereOffered)
    ).config

    const [managesPersonalApiKeys, invitationApproval] = await Promise.all([
      organizationId && config?.hideApiKeysTab
        ? managesOwnPersonalKeys(userId, organizationId)
        : true,
      readViewerInvitationApproval(
        userId,
        holdsGrants,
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
 * Whether what an item turns on would work once added. A person's own grant of a trigger or the
 * public API lets no automated run through, so offering it would build something that never runs:
 * it reads as withheld, and can be requested for the workspace.
 */
function worksWhereOffered({ audience, targetKey }: ApplicableAccessGrantItem): boolean {
  if (audience === 'workspaces') return true
  const item = parseAccessItemKey(targetKey)
  return !item || !isForAutomatedRunsOnly(item)
}

/**
 * How invitation approval applies to the viewer's invitations here: `unavailable` when they need
 * approval while their organization has access requests turned off, so every invitation of theirs
 * would fail.
 */
async function readViewerInvitationApproval(
  userId: string,
  holdsGrants: boolean,
  workspaceId: string,
  groupAsksForApproval: boolean
): Promise<'none' | 'required' | 'unavailable'> {
  if (!groupAsksForApproval) return 'none'
  const approval = await readInvitationApproval(userId, workspaceId, { holdsGrants })
  if (!approval.organizationId || !approval.groupRequires) return 'none'
  if (!needsInvitationApproval(approval)) return 'required'
  return (await isAccessRequestEnabled(approval.organizationId)) ? 'required' : 'unavailable'
}
