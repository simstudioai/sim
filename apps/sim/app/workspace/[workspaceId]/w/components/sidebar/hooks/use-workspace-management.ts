import { useCallback, useEffect, useMemo, useRef } from 'react'
import { createLogger } from '@sim/logger'
import { usePathname, useRouter } from 'next/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import {
  EMPTY_PINNED_WORKSPACE_IDS,
  useCreateWorkspace,
  useOrderedWorkspacesQuery,
  usePinnedWorkspaceIds,
  useRecordWorkspaceVisit,
  useToggleWorkspacePin,
  useWorkspaceCreationPolicy,
  type WorkspaceSummary,
} from '@/hooks/queries/workspace'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'

const logger = createLogger('useWorkspaceManagement')

interface UseWorkspaceManagementProps {
  workspaceId: string
  sessionUserId?: string
}

interface ResolveWorkspaceSwitchHrefParams {
  pathname: string
  currentWorkspaceId: string
  targetWorkspaceId: string
}

/**
 * Keeps the active settings section across workspace switches without carrying
 * workspace-scoped detail IDs into the destination workspace.
 */
export function resolveWorkspaceSwitchHref({
  pathname,
  currentWorkspaceId,
  targetWorkspaceId,
}: ResolveWorkspaceSwitchHrefParams): string {
  const targetWorkspaceHref = `/workspace/${targetWorkspaceId}`
  const settingsPrefix = `/workspace/${currentWorkspaceId}/settings/`
  if (!pathname.startsWith(settingsPrefix)) return targetWorkspaceHref

  const [section] = pathname.slice(settingsPrefix.length).split('/')
  if (!section) {
    throw new Error(`Settings pathname is missing a section: ${pathname}`)
  }

  return `${targetWorkspaceHref}/settings/${section}`
}

/**
 * The switcher's workspace operations: fetching, pinning, switching and creating workspaces.
 * Handles URL synchronization and recency-based ordering. Route access is
 * validated by the workspace layout so a denied deep link is never replaced by
 * an unrelated fallback workspace.
 *
 * @param props.workspaceId - The current workspace ID from the URL
 * @param props.sessionUserId - The current user's session ID
 * @returns Workspace state and operations
 */
export function useWorkspaceManagement({
  workspaceId,
  sessionUserId,
}: UseWorkspaceManagementProps) {
  const router = useRouter()
  const pathname = usePathname()
  const switchToWorkspace = useWorkflowRegistry((state) => state.switchToWorkspace)

  const { data: workspaces = [], isLoading: isWorkspacesLoading } = useOrderedWorkspacesQuery(
    Boolean(sessionUserId)
  )
  const { data: workspaceCreationPolicy = null } = useWorkspaceCreationPolicy(
    Boolean(sessionUserId)
  )
  const { data: pinnedWorkspaceIds = EMPTY_PINNED_WORKSPACE_IDS } = usePinnedWorkspaceIds(
    Boolean(sessionUserId)
  )
  const { mutate: toggleWorkspacePinMutate } = useToggleWorkspacePin()
  const { mutate: recordWorkspaceVisit } = useRecordWorkspaceVisit()

  const createWorkspaceMutation = useCreateWorkspace()

  const workspaceIdRef = useRef<string>(workspaceId)
  const routerRef = useRef<ReturnType<typeof useRouter>>(router)

  workspaceIdRef.current = workspaceId
  routerRef.current = router

  const toggleWorkspacePin = useCallback(
    (workspaceId: string) => {
      const pinned = pinnedWorkspaceIds.has(workspaceId)
      toggleWorkspacePinMutate(
        { workspaceId, pinned: !pinned },
        {
          onError: (error) =>
            toastError(pinned ? "Couldn't unpin workspace" : "Couldn't pin workspace", error),
        }
      )
    },
    [pinnedWorkspaceIds, toggleWorkspacePinMutate]
  )

  const activeWorkspace = useMemo(() => {
    if (!workspaces.length) return null
    return workspaces.find((w) => w.id === workspaceId) ?? null
  }, [workspaces, workspaceId])

  useEffect(() => {
    if (workspaceId && sessionUserId) recordWorkspaceVisit(workspaceId)
  }, [workspaceId, sessionUserId, recordWorkspaceVisit])

  const activeWorkspaceRef = useRef<WorkspaceSummary | null>(activeWorkspace)
  activeWorkspaceRef.current = activeWorkspace

  const switchWorkspace = useCallback(
    async (workspace: WorkspaceSummary) => {
      if (activeWorkspaceRef.current?.id === workspace.id) {
        return
      }

      const href = resolveWorkspaceSwitchHref({
        pathname,
        currentWorkspaceId: workspaceIdRef.current,
        targetWorkspaceId: workspace.id,
      })

      try {
        switchToWorkspace(workspace.id)
        routerRef.current.push(href)
        logger.info(`Switched to workspace: ${workspace.name} (${workspace.id})`)
      } catch (error) {
        logger.error('Error switching workspace:', error)
      }
    },
    [pathname, switchToWorkspace]
  )

  const handleCreateWorkspace = useCallback(
    async (name: string) => {
      try {
        logger.info(`Creating new workspace: ${name}`)

        const newWorkspace = await createWorkspaceMutation.mutateAsync({ name })
        logger.info('Created new workspace:', newWorkspace)

        await switchWorkspace(newWorkspace)
      } catch (error) {
        logger.error('Error creating workspace:', error)
        throw error
      }
    },
    [switchWorkspace]
  )

  return {
    workspaces,
    pinnedWorkspaceIds,
    toggleWorkspacePin,
    workspaceCreationPolicy,
    activeWorkspace,
    isWorkspacesLoading,
    isCreatingWorkspace: createWorkspaceMutation.isPending,
    switchWorkspace,
    handleCreateWorkspace,
  }
}
