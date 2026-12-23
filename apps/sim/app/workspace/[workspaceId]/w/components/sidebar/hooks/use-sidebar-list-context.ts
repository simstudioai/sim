'use client'

import { createContext, type RefObject, useContext, useMemo } from 'react'
import { noop } from '@sim/utils/helpers'
import type { MoveOptionNode } from '@/app/workspace/[workspaceId]/components/folders/move-options'

interface SidebarListContextValue {
  /** Whether any drag operation is currently in progress */
  isAnyDragActive: boolean
  /** Whether item dragging is disabled (e.g. viewer permissions) */
  dragDisabled: boolean
  /**
   * Live id of the workflow open in the URL, held in a ref so rows read it at
   * click/delete time without subscribing to `useParams` — which would re-render
   * every row on each tab navigation and defeat their memoization.
   */
  activeWorkflowIdRef: RefObject<string | undefined>
  /** Selects a workflow on click (single or shift-range selection) */
  onWorkflowClick: (workflowId: string, shiftKey: boolean) => void
  /** Selects a folder on modifier-click (shift-range or cmd/ctrl-toggle selection) */
  onFolderClick: (folderId: string, shiftKey: boolean, metaKey: boolean) => void
  /** Notifies the list that an item drag started from the given parent folder */
  onItemDragStart: (parentFolderId: string | null) => void
  /** Notifies the list that an item drag ended */
  onItemDragEnd: () => void
  /** The Move to destinations for a selection, leaving out the selected folders and their subtrees */
  getMoveOptions: (excludeFolderIds: readonly string[]) => MoveOptionNode[]
  /** Moves a selection into a folder, or to the root when `null` */
  onMoveSelection: (
    selection: { workflowIds: string[]; folderIds: string[] },
    destinationFolderId: string | null
  ) => void
}

const noopActiveWorkflowIdRef: RefObject<string | undefined> = { current: undefined }

/**
 * Context for sharing list-item interaction handlers and drag state across
 * sidebar workflow-list components. Eliminates prop drilling of selection
 * and drag callbacks into WorkflowItem/FolderItem.
 */
export const SidebarListContext = createContext<SidebarListContextValue>({
  isAnyDragActive: false,
  dragDisabled: false,
  activeWorkflowIdRef: noopActiveWorkflowIdRef,
  onWorkflowClick: noop,
  onFolderClick: noop,
  onItemDragStart: noop,
  onItemDragEnd: noop,
  getMoveOptions: () => [],
  onMoveSelection: noop,
})

/**
 * Hook to access the sidebar list context.
 * Use this in WorkflowItem, FolderItem, etc. for selection/drag callbacks and drag state.
 *
 * @returns The current sidebar list context value
 */
export function useSidebarListContext(): SidebarListContextValue {
  return useContext(SidebarListContext)
}

/**
 * Hook to create a memoized sidebar list context value.
 *
 * @param value - The handlers and drag state to expose to list items
 * @returns Memoized context value to provide to SidebarListContext.Provider
 */
export function useSidebarListContextValue(
  value: SidebarListContextValue
): SidebarListContextValue {
  const {
    isAnyDragActive,
    dragDisabled,
    activeWorkflowIdRef,
    onWorkflowClick,
    onFolderClick,
    onItemDragStart,
    onItemDragEnd,
    getMoveOptions,
    onMoveSelection,
  } = value

  return useMemo(
    () => ({
      isAnyDragActive,
      dragDisabled,
      activeWorkflowIdRef,
      onWorkflowClick,
      onFolderClick,
      onItemDragStart,
      onItemDragEnd,
      getMoveOptions,
      onMoveSelection,
    }),
    [
      isAnyDragActive,
      dragDisabled,
      activeWorkflowIdRef,
      onWorkflowClick,
      onFolderClick,
      onItemDragStart,
      onItemDragEnd,
      getMoveOptions,
      onMoveSelection,
    ]
  )
}
