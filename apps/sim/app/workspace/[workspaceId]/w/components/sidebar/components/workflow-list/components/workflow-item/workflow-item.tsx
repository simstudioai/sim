'use client'

import { memo, useCallback, useMemo, useRef, useState } from 'react'
import {
  chipVariants,
  cn,
  OverflowText,
  RowActions,
  rowActionsGroupClass,
  toast,
  useCopyToClipboard,
} from '@sim/emcn'
import { Lock, MoreHorizontal } from '@sim/emcn/icons'
import Link from 'next/link'
import { SIM_RESOURCES_DRAG_TYPE } from '@/lib/mothership/resource-types'
import { parseMoveOptionValue } from '@/app/workspace/[workspaceId]/components/folders/move-options'
import { INLINE_RENAME_INPUT_CLASS } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { SidebarRowAction } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-row-actions'
import { ContextMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/context-menu/context-menu'
import { DeleteModal } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/delete-modal/delete-modal'
import { Avatars } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/workflow-item/avatars/avatars'
import {
  useItemDrag,
  useItemRename,
  useSidebarListContext,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks'
import {
  buildDragResources,
  createSidebarDragGhost,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/utils'
import {
  useCanDelete,
  useDeleteSelection,
  useDeleteWorkflow,
  useDuplicateSelection,
  useExportSelection,
  useExportWorkflow,
} from '@/app/workspace/[workspaceId]/w/hooks'
import { useFolderMap } from '@/hooks/queries/folders'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import {
  canDuplicateAny,
  isFolderOrAncestorLocked,
  isWorkflowEffectivelyLocked,
} from '@/hooks/queries/utils/folder-tree'
import { getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { useUpdateWorkflow } from '@/hooks/queries/workflows'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useFolderStore } from '@/stores/folders/store'
import type { WorkflowMetadata } from '@/stores/workflows/registry/types'

interface WorkflowItemProps {
  workspaceId: string
  workflow: WorkflowMetadata
  active: boolean
}

/**
 * WorkflowItem component displaying a single workflow with drag and selection support.
 * Selection and drag callbacks come from the sidebar list context; uses the item drag
 * hook for unified drag behavior.
 *
 * @param props - Component props
 * @returns Workflow item with drag and selection support
 */
export const WorkflowItem = memo(function WorkflowItem({
  workspaceId,
  workflow,
  active,
}: WorkflowItemProps) {
  const {
    isAnyDragActive,
    dragDisabled,
    activeWorkflowIdRef,
    onWorkflowClick,
    onItemDragStart,
    onItemDragEnd,
    getMoveOptions,
    onMoveSelection,
  } = useSidebarListContext()
  const selectedWorkflows = useFolderStore((state) => state.selectedWorkflows)
  const updateWorkflowMutation = useUpdateWorkflow()
  const { hasEditRole, hasAdminRole, editPausedReason } = useUserPermissionsContext()
  const isSelected = selectedWorkflows.has(workflow.id)

  const { data: foldersById = {} } = useFolderMap(workspaceId)
  const inheritedFolderLocked = isFolderOrAncestorLocked(workflow.folderId, foldersById)
  const effectiveLocked = isWorkflowEffectivelyLocked(workflow, foldersById)

  const { canDeleteWorkflows, canDeleteFolder } = useCanDelete({ workspaceId })

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false)
  const [deleteItemType, setDeleteItemType] = useState<'workflow' | 'mixed'>('workflow')
  const [deleteModalNames, setDeleteModalNames] = useState<string | string[]>('')
  const [canDeleteSelection, setCanDeleteSelection] = useState(true)
  const [canDuplicateSelection, setCanDuplicateSelection] = useState(true)

  const capturedSelectionRef = useRef<{
    workflowIds: string[]
    folderIds: string[]
    isMixed: boolean
    names: string[]
  } | null>(null)

  /**
   * Handle opening the delete modal - uses pre-captured selection state
   */
  const handleOpenDeleteModal = useCallback(() => {
    if (!capturedSelectionRef.current) return

    const { isMixed, names } = capturedSelectionRef.current

    if (isMixed) {
      setDeleteItemType('mixed')
    } else {
      setDeleteItemType('workflow')
    }

    setDeleteModalNames(names.length > 1 ? names : names[0] || '')
    setIsDeleteModalOpen(true)
  }, [])

  const { isDeleting: isDeletingWorkflows, handleDeleteWorkflow: handleDeleteWorkflows } =
    useDeleteWorkflow({
      workspaceId,
      workflowIds: capturedSelectionRef.current?.workflowIds || [],
      isActive: (workflowIds) => workflowIds.includes(activeWorkflowIdRef.current ?? ''),
      onSuccess: () => setIsDeleteModalOpen(false),
    })

  const { isDeleting: isDeletingSelection, handleDeleteSelection } = useDeleteSelection({
    workspaceId,
    workflowIds: capturedSelectionRef.current?.workflowIds || [],
    folderIds: capturedSelectionRef.current?.folderIds || [],
    isActiveWorkflow: (id) => id === activeWorkflowIdRef.current,
    onSuccess: () => setIsDeleteModalOpen(false),
  })

  const isDeleting = isDeletingWorkflows || isDeletingSelection

  const handleConfirmDelete = useCallback(async () => {
    if (!capturedSelectionRef.current) return

    const { isMixed } = capturedSelectionRef.current

    if (isMixed) {
      await handleDeleteSelection()
    } else {
      await handleDeleteWorkflows()
    }
  }, [handleDeleteSelection, handleDeleteWorkflows])

  const { isDuplicating: isDuplicatingSelection, handleDuplicateSelection } = useDuplicateSelection(
    { workspaceId }
  )

  const { handleExportWorkflow: handleExportWorkflows } = useExportWorkflow({ workspaceId })
  const { handleExportSelection } = useExportSelection({ workspaceId })

  const handleDuplicate = useCallback(() => {
    if (!capturedSelectionRef.current) return

    const { workflowIds, folderIds } = capturedSelectionRef.current
    handleDuplicateSelection(workflowIds, folderIds)
  }, [handleDuplicateSelection])

  const handleExport = useCallback(() => {
    if (!capturedSelectionRef.current) return

    const { isMixed, workflowIds, folderIds } = capturedSelectionRef.current

    if (isMixed) {
      handleExportSelection(workflowIds, folderIds)
    } else {
      if (workflowIds.length === 0) return
      handleExportWorkflows(workflowIds)
    }
  }, [handleExportWorkflows, handleExportSelection])

  const handleOpenInNewTab = useCallback(() => {
    window.open(`/workspace/${workspaceId}/w/${workflow.id}`, '_blank')
  }, [workspaceId, workflow.id])

  const { copy: copyToClipboard } = useCopyToClipboard()
  const handleCopyId = useCallback(() => {
    void copyToClipboard(workflow.id).then((copied) => {
      if (copied) toast.success('ID copied')
      else toast.error("Couldn't copy ID")
    })
  }, [copyToClipboard, workflow.id])

  const handleMove = useCallback(
    (optionValue: string) => {
      const selection = capturedSelectionRef.current
      if (!selection) return
      onMoveSelection(
        { workflowIds: selection.workflowIds, folderIds: selection.folderIds },
        parseMoveOptionValue(optionValue)
      )
    },
    [onMoveSelection]
  )

  const handleToggleLock = useCallback(() => {
    if (inheritedFolderLocked) return
    updateWorkflowMutation.mutate({
      workspaceId,
      workflowId: workflow.id,
      metadata: { locked: !workflow.locked },
    })
  }, [updateWorkflowMutation, workflow.id, workflow.locked, inheritedFolderLocked, workspaceId])

  const isEditingRef = useRef(false)
  const dragGhostRef = useRef<HTMLElement | null>(null)

  const {
    isOpen: isContextMenuOpen,
    position,
    menuRef,
    handleContextMenu: handleContextMenuBase,
    closeMenu,
    preventDismiss,
  } = useContextMenu()

  const isMixedSelection = useMemo(() => {
    return capturedSelectionRef.current?.isMixed ?? false
  }, [isContextMenuOpen])
  const contextMenuSelectedCount = capturedSelectionRef.current
    ? capturedSelectionRef.current.workflowIds.length +
      capturedSelectionRef.current.folderIds.length
    : 1

  const captureSelectionState = useCallback(() => {
    const store = useFolderStore.getState()
    const isCurrentlySelected = store.selectedWorkflows.has(workflow.id)

    if (!isCurrentlySelected) {
      // Replace selection with just this item (Finder/Explorer pattern)
      // This clears both workflow and folder selections
      store.clearAllSelection()
      store.selectWorkflow(workflow.id)
    }

    const finalWorkflowSelection = useFolderStore.getState().selectedWorkflows
    const finalFolderSelection = useFolderStore.getState().selectedFolders

    const workflowIds = Array.from(finalWorkflowSelection)
    const folderIds = Array.from(finalFolderSelection)
    const isMixed = workflowIds.length > 0 && folderIds.length > 0

    const workflows = getWorkflows(workspaceId)
    const folderMap = getFolderMap(workspaceId)

    const names: string[] = []
    for (const id of workflowIds) {
      const w = workflows.find((wf) => wf.id === id)
      if (w) names.push(w.name)
    }
    for (const id of folderIds) {
      const f = folderMap[id]
      if (f) names.push(f.name)
    }

    capturedSelectionRef.current = {
      workflowIds,
      folderIds,
      isMixed,
      names,
    }

    const canDeleteAllWorkflows = canDeleteWorkflows(workflowIds)
    const canDeleteAllFolders =
      folderIds.length === 0 || folderIds.every((id) => canDeleteFolder(id))
    setCanDeleteSelection(canDeleteAllWorkflows && canDeleteAllFolders)
    setCanDuplicateSelection(
      canDuplicateAny(
        workflows.filter((w) => finalWorkflowSelection.has(w.id)),
        folderIds,
        folderMap
      )
    )
  }, [workflow.id, canDeleteWorkflows, canDeleteFolder])

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      captureSelectionState()
      handleContextMenuBase(e)
    },
    [captureSelectionState, handleContextMenuBase]
  )

  const handleMorePointerDown = useCallback(() => {
    if (isContextMenuOpen) {
      preventDismiss()
    }
  }, [isContextMenuOpen, preventDismiss])

  const handleMoreClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.preventDefault()
      e.stopPropagation()

      if (isContextMenuOpen) {
        closeMenu()
        return
      }

      captureSelectionState()
      const rect = e.currentTarget.getBoundingClientRect()
      handleContextMenuBase({
        preventDefault: () => {},
        stopPropagation: () => {},
        clientX: rect.right,
        clientY: rect.top,
      } as React.MouseEvent)
    },
    [isContextMenuOpen, closeMenu, captureSelectionState, handleContextMenuBase]
  )

  const {
    isEditing,
    editValue,
    isRenaming,
    inputRef,
    setEditValue,
    handleStartEdit,
    handleKeyDown,
    handleInputBlur,
  } = useItemRename({
    initialName: workflow.name,
    onSave: async (newName) => {
      await updateWorkflowMutation.mutateAsync({
        workspaceId,
        workflowId: workflow.id,
        metadata: { name: newName },
      })
    },
    itemType: 'workflow',
    itemId: workflow.id,
  })

  isEditingRef.current = isEditing

  const onDragStart = useCallback(
    (e: React.DragEvent) => {
      if (isEditingRef.current) {
        e.preventDefault()
        return
      }

      const { selectedWorkflows, selectedFolders } = useFolderStore.getState()
      const isCurrentlySelected = selectedWorkflows.has(workflow.id)

      const selection = isCurrentlySelected
        ? {
            workflowIds: Array.from(selectedWorkflows),
            folderIds: Array.from(selectedFolders),
          }
        : {
            workflowIds: [workflow.id],
            folderIds: [],
          }

      e.dataTransfer.setData('sidebar-selection', JSON.stringify(selection))
      e.dataTransfer.effectAllowed = 'copyMove'

      const resources = buildDragResources(selection, workspaceId)
      if (resources.length > 0) {
        e.dataTransfer.setData(SIM_RESOURCES_DRAG_TYPE, JSON.stringify(resources))
      }

      const total = selection.workflowIds.length + selection.folderIds.length
      const ghostLabel = total > 1 ? `${workflow.name} +${total - 1} more` : workflow.name
      const icon = total === 1 ? { kind: 'workflow' as const } : undefined
      const ghost = createSidebarDragGhost(ghostLabel, icon)
      // Force reflow so the browser can capture the rendered element
      void ghost.offsetHeight
      e.dataTransfer.setDragImage(ghost, ghost.offsetWidth / 2, ghost.offsetHeight / 2)
      dragGhostRef.current = ghost

      onItemDragStart(workflow.folderId || null)
    },
    [workflow.id, workflow.name, workflow.folderId, workspaceId, onItemDragStart]
  )

  const {
    isDragging,
    shouldPreventClickRef,
    handleDragStart,
    handleDragEnd: handleDragEndBase,
  } = useItemDrag({
    onDragStart,
  })

  const handleDragEnd = useCallback(() => {
    if (dragGhostRef.current) {
      dragGhostRef.current.remove()
      dragGhostRef.current = null
    }
    handleDragEndBase()
    onItemDragEnd()
  }, [handleDragEndBase, onItemDragEnd])

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (effectiveLocked) return
      handleStartEdit()
    },
    [handleStartEdit, effectiveLocked]
  )

  const handleWorkflowSelect = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      e.stopPropagation()

      if (shouldPreventClickRef.current || isEditing) {
        e.preventDefault()
        return
      }

      if (e.metaKey || e.ctrlKey) {
        return
      }

      if (e.shiftKey) {
        e.preventDefault()
      }

      onWorkflowClick(workflow.id, e.shiftKey)
    },
    [shouldPreventClickRef, workflow.id, onWorkflowClick, isEditing]
  )

  /** Built only while the menu is open, from the selection captured when it opened. */
  const moveOptions = useMemo(
    () =>
      isContextMenuOpen && hasEditRole
        ? getMoveOptions(capturedSelectionRef.current?.folderIds ?? [])
        : undefined,
    [isContextMenuOpen, hasEditRole, getMoveOptions]
  )

  return (
    <>
      <Link
        href={`/workspace/${workspaceId}/w/${workflow.id}`}
        data-item-id={workflow.id}
        className={cn(
          chipVariants({
            active: active || isContextMenuOpen || (isSelected && selectedWorkflows.size > 1),
            fullWidth: true,
          }),
          rowActionsGroupClass,
          (isDragging || (isAnyDragActive && isSelected)) && 'opacity-50'
        )}
        draggable={!isEditing && !dragDisabled && !effectiveLocked}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onClick={handleWorkflowSelect}
        onContextMenu={handleContextMenu}
      >
        <div className='min-w-0 flex-1'>
          <div className='flex min-w-0 items-center gap-2'>
            {isEditing ? (
              <input
                ref={inputRef}
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                onKeyDown={handleKeyDown}
                onBlur={handleInputBlur}
                className={INLINE_RENAME_INPUT_CLASS}
                maxLength={100}
                disabled={isRenaming}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                }}
                autoComplete='off'
                autoCorrect='off'
                autoCapitalize='off'
                spellCheck='false'
              />
            ) : (
              <div className='min-w-0' onDoubleClick={handleDoubleClick}>
                <OverflowText label={workflow.name} className='block' />
              </div>
            )}
            {!isEditing && <Avatars workflowId={workflow.id} />}
          </div>
        </div>
        {!isEditing && (
          <RowActions
            open={isContextMenuOpen}
            revealOnHover={!isAnyDragActive}
            indicator={
              workflow.locked ? (
                <Lock
                  className='size-4 text-[var(--text-icon)]'
                  role='img'
                  aria-label='Workflow is locked'
                  aria-hidden={false}
                />
              ) : undefined
            }
          >
            <SidebarRowAction
              aria-label={`Actions for ${workflow.name}`}
              onPointerDown={handleMorePointerDown}
              onClick={handleMoreClick}
            >
              <MoreHorizontal className='size-4 text-[var(--text-icon)]' />
            </SidebarRowAction>
          </RowActions>
        )}
      </Link>

      <ContextMenu
        isOpen={isContextMenuOpen}
        position={position}
        menuRef={menuRef}
        onClose={closeMenu}
        onOpenInNewTab={handleOpenInNewTab}
        onCopyId={!isMixedSelection && selectedWorkflows.size <= 1 ? handleCopyId : undefined}
        onRename={handleStartEdit}
        renameInputRef={inputRef}
        onDuplicate={handleDuplicate}
        onExport={handleExport}
        onDelete={handleOpenDeleteModal}
        onMove={hasEditRole ? handleMove : undefined}
        moveOptions={moveOptions}
        disableMove={effectiveLocked}
        showOpenInNewTab={!isMixedSelection && selectedWorkflows.size <= 1}
        showRename={hasEditRole && !isMixedSelection && selectedWorkflows.size <= 1}
        showDuplicate={hasEditRole}
        duplicateLockReason={
          canDuplicateSelection ? undefined : 'Unlock the containing folder to duplicate'
        }
        showExport
        disableRename={effectiveLocked}
        disableDuplicate={isDuplicatingSelection || !canDuplicateSelection}
        showDelete={hasEditRole}
        disableDelete={!canDeleteSelection || effectiveLocked}
        deleteDisabledReason={
          effectiveLocked
            ? 'Unlock to delete'
            : canDeleteSelection
              ? undefined
              : 'A workspace keeps at least one workflow'
        }
        editPausedReason={editPausedReason}
        onToggleLock={handleToggleLock}
        showLock={hasAdminRole && !isMixedSelection && selectedWorkflows.size <= 1}
        disableLock={inheritedFolderLocked}
        isLocked={effectiveLocked}
        selectedCount={contextMenuSelectedCount}
      />

      <DeleteModal
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={handleConfirmDelete}
        isDeleting={isDeleting}
        itemType={deleteItemType}
        itemName={deleteModalNames}
      />
    </>
  )
})
