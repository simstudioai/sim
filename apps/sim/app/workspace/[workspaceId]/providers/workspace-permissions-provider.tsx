'use client'

import type React from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { useToast } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { useParams } from 'next/navigation'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useSocket } from '@/app/workspace/providers/socket-provider'
import { useStableFlag } from '@/hooks/use-stable-flag'
import { useUserPermissions, type WorkspaceUserPermissions } from '@/hooks/use-user-permissions'
import { useOperationQueueStore } from '@/stores/operation-queue/store'

const logger = createLogger('WorkspacePermissionsProvider')

/**
 * Anti-flicker timing for the "Reconnecting…" toast. Socket.IO flips
 * `isReconnecting` on any disconnect — including sub-second transport hiccups
 * that recover on the first retry — so we delay surfacing the toast until the
 * drop has lasted long enough to matter, then hold it on screen long enough to
 * read. Together these suppress both flicker modes (flash-on and flash-off)
 * while still alerting on real outages.
 */
const RECONNECTING_TOAST_DELAY_MS = 2000
const RECONNECTING_TOAST_MIN_VISIBLE_MS = 1500

interface PersistentToastOptions {
  description?: string
  action?: { label: string; onClick: () => void }
}

/**
 * Shows a persistent error toast while `message` is non-null, replaces it when
 * the message changes, and dismisses it when the message becomes null or the
 * owning component unmounts.
 */
function usePersistentErrorToast(message: string | null, options?: PersistentToastOptions) {
  const { toast } = useToast()
  const toastIdRef = useRef<string | null>(null)
  const shownMessageRef = useRef<string | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options

  const dismiss = useCallback(() => {
    if (!toastIdRef.current) {
      return
    }

    toast.dismiss(toastIdRef.current)
    toastIdRef.current = null
    shownMessageRef.current = null
  }, [])

  useEffect(() => {
    if (!message) {
      dismiss()
      return
    }

    if (toastIdRef.current && shownMessageRef.current === message) {
      return
    }

    dismiss()

    try {
      toastIdRef.current = toast.error(message, {
        ...optionsRef.current,
        duration: 0,
        persistAcrossRoutes: true,
      })
      shownMessageRef.current = message
    } catch (error) {
      logger.error('Failed to show persistent notification', { error, message })
    }
  }, [dismiss, message])

  useEffect(() => dismiss, [dismiss])
}

/** Why an edit control the viewer's role allows is disabled while the connection is down. */
const EDIT_PAUSED_REASON = 'Connection lost. Refresh the page.'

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

const WorkspacePermissionsContext = createContext<WorkspacePermissionsContextType>({
  userPermissions: {
    canRead: false,
    canEdit: false,
    canAdmin: false,
    hasEditRole: false,
    hasAdminRole: false,
    userPermissions: 'read',
  },
})

interface WorkspacePermissionsProviderProps {
  workspaceId?: string
  workflowId?: string
  isFileViewer?: boolean
  children: React.ReactNode
}

/**
 * Provides the viewer's connection-aware workspace access throughout the app. The permission is
 * the one the host context already resolved on the server, so this never reads the roster.
 * Enforces read-only mode when offline to prevent data loss.
 */
export function WorkspacePermissionsProvider({
  children,
  workspaceId: scopedWorkspaceId,
  workflowId,
  isFileViewer: scopedFileViewer,
}: WorkspacePermissionsProviderProps) {
  const params = useParams()
  const urlWorkflowId = scopedWorkspaceId ? workflowId : (params?.workflowId as string | undefined)
  const isFileViewer = scopedFileViewer ?? Boolean(params?.fileId)
  const hostContext = useWorkspaceHostContext()

  const hasOperationError = useOperationQueueStore((state) => state.hasOperationError)
  const { isReconnecting, isRetryingWorkflowJoin, blockedJoinWorkflowId } = useSocket()

  const isOfflineMode = hasOperationError
  const isJoinBlocked = Boolean(blockedJoinWorkflowId) && blockedJoinWorkflowId === urlWorkflowId
  const showReconnecting = useStableFlag(isReconnecting, {
    delayMs: RECONNECTING_TOAST_DELAY_MS,
    minVisibleMs: RECONNECTING_TOAST_MIN_VISIBLE_MS,
  })
  const realtimeStatusMessage =
    isOfflineMode || isFileViewer
      ? null
      : showReconnecting
        ? 'Reconnecting…'
        : isRetryingWorkflowJoin
          ? 'Joining workflow…'
          : null

  usePersistentErrorToast(realtimeStatusMessage)
  // Offline mode only recovers via workspace switch or refresh; the join block
  // lifts when the user targets a different workflow or refreshes.
  usePersistentErrorToast(isOfflineMode ? 'Connection unavailable' : null, {
    description: 'Recent changes may not have been saved. Refresh to reconnect.',
    action: { label: 'Refresh', onClick: () => window.location.reload() },
  })
  usePersistentErrorToast(isJoinBlocked ? "Couldn't connect to workflow" : null, {
    description: "Changes can't be saved. Refresh to try again.",
    action: { label: 'Refresh', onClick: () => window.location.reload() },
  })

  const baseUserPermissions = useUserPermissions(hostContext.viewer.permission)

  const userPermissions = useMemo((): ConnectedUserPermissions => {
    const roles = {
      hasEditRole: baseUserPermissions.canEdit,
      hasAdminRole: baseUserPermissions.canAdmin,
    }
    if (isOfflineMode || isJoinBlocked) {
      return {
        ...baseUserPermissions,
        ...roles,
        canEdit: false,
        canAdmin: false,
        canRead: baseUserPermissions.canRead,
        isOfflineMode,
        editPausedReason: baseUserPermissions.canEdit ? EDIT_PAUSED_REASON : undefined,
      }
    }

    return {
      ...baseUserPermissions,
      ...roles,
      isOfflineMode: false,
    }
  }, [baseUserPermissions, isOfflineMode, isJoinBlocked])

  const contextValue = useMemo(() => ({ userPermissions }), [userPermissions])

  return (
    <WorkspacePermissionsContext.Provider value={contextValue}>
      {children}
    </WorkspacePermissionsContext.Provider>
  )
}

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
