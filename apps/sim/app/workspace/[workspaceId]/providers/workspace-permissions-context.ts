'use client'

import { createContext, useContext } from 'react'
import type { WorkspaceUserPermissions } from '@/hooks/use-user-permissions'

/**
 * The viewer's workspace access with the realtime workflow connection applied. `canEdit` and
 * `canAdmin` turn false while that connection is paused: the operation queue failed
 * (`isOfflineMode`), or the server refused to join the workflow in the URL. The join refusal
 * covers that one workflow only, but both pause every reader of `canEdit`, `canAdmin` and
 * `editPausedReason`.
 *
 * So only a command whose write goes through the workflow connection (canvas, block and editor
 * edits sent over the socket) reads `canEdit`/`canAdmin`, staying shown by role and disabled with
 * `editPausedReason`; so does Deploy, which publishes the saved draft those lost edits never
 * reached. Anything else saves over HTTP: it reads `hasEditRole`/`hasAdminRole` and never pauses.
 * `check:source-conventions` (`offline-pause`) keeps `editPausedReason` inside the editor.
 */
export type ConnectedUserPermissions = WorkspaceUserPermissions & {
  /** The realtime operation queue failed; recovers only on refresh or a workspace switch. */
  isOfflineMode?: boolean
  /** The role alone allows editing, whatever the connection. Gates every HTTP write. */
  hasEditRole: boolean
  /** The role alone is admin, whatever the connection. Gates every HTTP write. */
  hasAdminRole: boolean
  /** Set while the role allows editing but the workflow connection pauses it. */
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
 * Accesses workspace permissions from context. Outside a WorkspacePermissionsProvider it returns
 * the all-false default, so a surface that also renders outside a workspace reads no access.
 */
export function useWorkspacePermissionsContext(): WorkspacePermissionsContextType {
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
