'use client'

import { useWorkspaceCapabilities } from '@/app/(product)/_lib/data/workspace-capabilities'
import { useWorkspacePermissionsQuery } from '@/hooks/queries/workspace'
import { useUserPermissions } from '@/hooks/use-user-permissions'

/**
 * What the viewer may do with a workspace's files: write access from their workspace role, and the
 * admin policy that governs sharing. The API enforces both; these only decide what is offered.
 */
export function useFileAccess(workspaceId: string) {
  const permissions = useWorkspacePermissionsQuery(workspaceId)
  const viewer = useUserPermissions(
    permissions.data ?? null,
    permissions.isLoading,
    permissions.error?.message ?? null
  )
  const { isCapabilityAllowed } = useWorkspaceCapabilities(workspaceId)
  return {
    canEdit: viewer.canEdit,
    /** The admin policy's gate: sharing, its access methods, and archive downloads. */
    isCapabilityAllowed,
  }
}
