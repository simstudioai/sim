'use client'

import { createContext, useContext } from 'react'
import type { WorkspaceUserPermissions } from '@/hooks/use-user-permissions'

/**
 * The viewer's workspace access with the connection applied: `canEdit` and `canAdmin` are false
 * while offline or refused a workflow join. Hide a control on the role flags (`hasEditRole`,
 * `hasAdminRole`); disable it on `canEdit`/`canAdmin` with `editPausedReason`.
 */
export type ConnectedUserPermissions = WorkspaceUserPermissions & {
  isOfflineMode?: boolean
  /** The role alone allows editing, whatever the connection. */
  hasEditRole: boolean
  /** The role alone is admin, whatever the connection. */
  hasAdminRole: boolean
  /** Set while the role allows editing but the connection pauses it. */
  editPausedReason?: string
}

interface WorkspacePermissionsContextType {
  userPermissions: ConnectedUserPermissions
}

export const WorkspacePermissionsContext = createContext<WorkspacePermissionsContextType>({
  userPermissions: {
    canRead: false,
    canEdit: false,
    canAdmin: false,
    hasEditRole: false,
    hasAdminRole: false,
    userPermissions: 'read',
  },
})

/**
 * Accesses workspace permissions data and operations from context.
 * Must be used within a WorkspacePermissionsProvider.
 */
export function useWorkspacePermissionsContext(): WorkspacePermissionsContextType {
  const context = useContext(WorkspacePermissionsContext)
  if (!context) {
    throw new Error(
      'useWorkspacePermissionsContext must be used within a WorkspacePermissionsProvider'
    )
  }
  return context
}

export function useOptionalWorkspacePermissionsContext(): WorkspacePermissionsContextType | null {
  return useContext(WorkspacePermissionsContext)
}

/**
 * Accesses the current user's computed permissions including offline mode status.
 * Convenience hook that extracts userPermissions from the context.
 */
export function useUserPermissionsContext(): ConnectedUserPermissions {
  const { userPermissions } = useWorkspacePermissionsContext()
  return userPermissions
}
