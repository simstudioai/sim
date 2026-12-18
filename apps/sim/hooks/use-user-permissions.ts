import { useMemo } from 'react'
import type { WorkspacePermission } from '@/lib/api/contracts/workspaces'

export interface WorkspaceUserPermissions {
  canRead: boolean
  canEdit: boolean
  canAdmin: boolean
  userPermissions: WorkspacePermission
  isLoading: boolean
  error: string | null
}

/**
 * The capability flags for the viewer's resolved workspace permission. A `null` permission
 * (still loading, or refused) grants nothing. The permission is already resolved, so it is never
 * loading and carries no error; the fields stay for the context's consumers.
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
      isLoading: false,
      error: null,
    }),
    [permission]
  )
}
