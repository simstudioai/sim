'use client'

import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspacesQuery } from '@/hooks/queries/workspace'

/**
 * Whether the workspace takes invites: the deployment switch and the permission group's
 * `invitations.send` capability, which are silent about why, and the workspace's plan policy, which
 * says why. The capability follows the seam's pending rule; the server refuses every closed invite.
 */
export function useWorkspaceInvitePolicy(workspaceId: string) {
  const { invitationsDisabled } = useDeploymentShape()
  const { isCapabilityAllowed } = useWorkspaceCapabilities(workspaceId)
  const { data: workspaces } = useWorkspacesQuery()
  const inviteDisabledReason =
    workspaces?.find((workspace) => workspace.id === workspaceId)?.inviteDisabledReason ?? null
  return {
    inviteDisabledReason,
    isInvitationsDisabled:
      invitationsDisabled ||
      !isCapabilityAllowed('invitations.send') ||
      inviteDisabledReason !== null,
  }
}
