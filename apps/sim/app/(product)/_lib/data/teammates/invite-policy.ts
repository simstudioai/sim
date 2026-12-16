'use client'

import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

/**
 * Whether the workspace takes invites: the deployment switch and the viewer's permission group,
 * which are silent about why, and the workspace's plan policy, which says why. Where the group
 * requires approval, a group withholding `invitations.send` still lets workspace admins invite
 * under `invitations.workspace`, each invitation becoming a request; with the organization's
 * requests off (`unavailable`), inviting is withheld. The capability follows the seam's pending
 * rule; the server refuses every closed invite.
 */
export function useWorkspaceInvitePolicy(workspaceId: string) {
  const { invitationsDisabled } = useDeploymentShape()
  const { policy, isCapabilityAllowed } = useWorkspaceCapabilities(workspaceId)
  const { data: workspaces } = useWorkspacesQuery()
  const invitationApproval = policy.data?.invitationApproval
  const inviteDisabledReason =
    workspaces?.find((workspace) => workspace.id === workspaceId)?.inviteDisabledReason ?? null
  return {
    inviteDisabledReason,
    isInvitationsDisabled:
      invitationsDisabled ||
      invitationApproval === 'unavailable' ||
      !isCapabilityAllowed(
        invitationApproval === 'none' ? 'invitations.send' : 'invitations.workspace'
      ) ||
      inviteDisabledReason !== null,
  }
}
