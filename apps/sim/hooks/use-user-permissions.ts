import { useMemo } from 'react'
import type { WorkspacePermission } from '@/lib/api/contracts/workspaces'

export interface WorkspaceUserPermissions {
  canRead: boolean
  canEdit: boolean
  canAdmin: boolean
  userPermissions: WorkspacePermission
}

/**
 * The capability flags for the viewer's resolved workspace permission. A `null` permission
 * (still loading, or refused) grants nothing.
 */
export function useUserPermissions(
  permission: WorkspacePermission | null
): WorkspaceUserPermissions {
  return useMemo(
    () => ({
      canRead: permission !== null,
      canEdit: permission === 'write' || permission === 'admin',
      canAdmin: permission === 'admin',
      userPermissions: permission ?? 'read',
    }),
    [permission]
  )
}
