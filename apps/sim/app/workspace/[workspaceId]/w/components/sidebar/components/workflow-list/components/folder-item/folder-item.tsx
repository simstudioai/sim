'use client'

import { memo, useCallback, useMemo, useRef, useState } from 'react'
import {
  chipContentIconClass,
  chipVariants,
  cn,
  disclosureChevronClass,
  OverflowText,
  RowActions,
  rowActionsGroupClass,
} from '@sim/emcn'
import { ChevronRight, Folder, FolderOpen, Lock, MoreHorizontal } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { useRouter } from 'next/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { SIM_RESOURCES_DRAG_TYPE } from '@/lib/mothership/resource-types'
import { generateSubfolderName } from '@/lib/workspaces/naming'
import { parseMoveOptionValue } from '@/app/workspace/[workspaceId]/components/folders/move-options'
import { INLINE_RENAME_INPUT_CLASS } from '@/app/workspace/[workspaceId]/components/inline-rename-input'
import { copyRecordId } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import { SidebarRowAction } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-row-actions'
import { ContextMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/context-menu/context-menu'
import { DeleteModal } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/delete-modal/delete-modal'
import {
  useFolderExpand,
  useItemDrag,
  useSidebarListContext,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks'
import { SIDEBAR_SCROLL_EVENT } from '@/app/workspace/[workspaceId]/w/components/sidebar/sidebar'
import {
  buildDragResources,
  createSidebarDragGhost,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/utils'
import {
  useCanDelete,
  useDeleteFolder,
  useDeleteSelection,
  useDuplicateFolder,
  useDuplicateSelection,
  useExportFolder,
  useExportSelection,
} from '@/app/workspace/[workspaceId]/w/hooks'
import { useCreateFolder, useFolderMap, useUpdateFolder } from '@/hooks/queries/folders'
import { getFolderMap } from '@/hooks/queries/utils/folder-cache'
import {
  canDuplicateAny,
  isFolderEffectivelyLocked,
  isFolderOrAncestorLocked,
} from '@/hooks/queries/utils/folder-tree'
import { getWorkflows } from '@/hooks/queries/utils/workflow-cache'
import { useCreateWorkflow } from '@/hooks/queries/workflows'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { useFolderStore } from '@/stores/folders/store'
import type { FolderTreeNode } from '@/stores/folders/types'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import { generateCreativeWorkflowName } from '@/stores/workflows/registry/utils'

const logger = createLogger('FolderItem')

interface FolderItemProps {
  workspaceId: string
  folder: FolderTreeNode
}

export const FolderItem = memo(function FolderItem({ workspaceId, folder }: FolderItemProps) {
  const {
    isAnyDragActive,
    dragDisabled,
    activeWorkflowIdRef,
    onFolderClick,
    onItemDragStart,
    onItemDragEnd,
    getMoveOptions,
    onMoveSelection,
  } = useSidebarListContext()
  const router = useRouter()
  const { mutate: updateFolder, mutateAsync: updateFolderAsync } = useUpdateFolder()
  const createWorkflowMutation = useCreateWorkflow()
  const createWorkflowMutate = createWorkflowMutation.mutate
  const { mutateAsync: createFolder, isPending: isCreatingFolder } = useCreateFolder()
  const { hasEditRole, hasAdminRole, editPausedReason } = useUserPermissionsContext()
  const selectedFolders = useFolderStore((state) => state.selectedFolders)
  const isSelected = selectedFolders.has(folder.id)

  const { data: foldersById = {} } = useFolderMap(workspaceId)
  const inheritedFolderLocked = isFolderOrAncestorLocked(folder.parentId, foldersById)
  const effectiveLocked = isFolderEffectivelyLocked(folder, foldersById)

  const { canDeleteFolder, canDeleteWorkflows } = useCanDelete({ workspaceId })

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false)
  const [deleteItemType, setDeleteItemType] = useState<'folder' | 'mixed'>('folder')
  const [deleteItemNames, setDeleteItemNames] = useState<string | string[]>(folder.name)

  const capturedSelectionRef = useRef<{
    workflowIds: string[]
    folderIds: string[]
    isMixed: boolean
    names: string[]
  } | null>(null)

  const [canDeleteSelection, setCanDeleteSelection] = useState(true)
  const [canDuplicateSelection, setCanDuplicateSelection] = useState(true)

  const { isDeleting: isDeletingThisFolder, handleDeleteFolder: handleDeleteThisFolder } =
    useDeleteFolder({
      workspaceId,
      folderIds: folder.id,
      onSuccess: () => setIsDeleteModalOpen(false),
    })

  const { isDeleting: isDeletingSelection, handleDeleteSelection } = useDeleteSelection({
    workspaceId,
    workflowIds: capturedSelectionRef.current?.workflowIds || [],
    folderIds: capturedSelectionRef.current?.folderIds || [],
    isActiveWorkflow: (id) => id === activeWorkflowIdRef.current,
    onSuccess: () => setIsDeleteModalOpen(false),
  })

  const isDeleting = isDeletingThisFolder || isDeletingSelection

  const { handleDuplicateFolder: handleDuplicateThisFolder } = useDuplicateFolder({
    workspaceId,
    folderIds: folder.id,
  })

  const { isDuplicating: isDuplicatingSelection, handleDuplicateSelection } = useDuplicateSelection(
    {
      workspaceId,
    }
  )

  const {
    isExporting: isExportingThisFolder,
    hasWorkflows,
    handleExportFolder: handleExportThisFolder,
  } = useExportFolder({
    workspaceId,
    folderId: folder.id,
  })

  const { isExporting: isExportingSelection, handleExportSelection } = useExportSelection({
    workspaceId,
  })

  const isExporting = isExportingThisFolder || isExportingSelection

  const {
    isExpanded,
    handleToggleExpanded,
    expandFolder,
    handleKeyDown: handleExpandKeyDown,
  } = useFolderExpand({
    folderId: folder.id,
  })

  const isEditingRef = useRef(false)
  const dragGhostRef = useRef<HTMLElement | null>(null)

  const handleCreateWorkflowInFolder = useCallback(() => {
    if (effectiveLocked) return
    const name = generateCreativeWorkflowName()
    const id = generateId()

    createWorkflowMutate({
      workspaceId,
      folderId: folder.id,
      name,
      id,
      deduplicate: true,
    })

    useWorkflowRegistry.getState().markWorkflowCreating(id)
    expandFolder()
    router.push(`/workspace/${workspaceId}/w/${id}`)
    window.dispatchEvent(new CustomEvent(SIDEBAR_SCROLL_EVENT, { detail: { itemId: id } }))
  }, [createWorkflowMutate, workspaceId, folder.id, effectiveLocked, router, expandFolder])

  const handleCreateFolderInFolder = useCallback(async () => {
    if (effectiveLocked) return
    try {
      /**
       * The name has to be unique before it is sent: `folder` has a partial unique index on
       * active (workspaceId, resourceType, parentId, name), so a hardcoded 'New folder'
       * 409s on the second invocation — and the user never chose this name, so there is
       * nothing for them to correct. Mirrors the root-level create in
       * `use-folder-operations`, which already names through this helper.
       */
      const name = await generateSubfolderName(workspaceId, folder.id)
      const result = await createFolder({
        workspaceId,
        name,
        parentId: folder.id,
        id: generateId(),
      })
      if (result.id) {
        expandFolder()
        window.dispatchEvent(
          new CustomEvent(SIDEBAR_SCROLL_EVENT, { detail: { itemId: result.id } })
        )
      }
    } catch (error) {
      logger.error('Failed to create folder:', error)
      toastError("Couldn't create folder", error)
    }
  }, [createFolder, workspaceId, folder.id, effectiveLocked, expandFolder])

  const handleCopyId = useCallback(() => copyRecordId(folder.id), [folder.id])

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
    updateFolder({
      workspaceId,
      id: folder.id,
      updates: { locked: !folder.locked },
    })
  }, [folder.id, folder.locked, inheritedFolderLocked, updateFolder, workspaceId])

  const onDragStart = useCallback(
    (e: React.DragEvent) => {
      if (isEditingRef.current) {
        e.preventDefault()
        return
      }

      const { selectedWorkflows, selectedFolders } = useFolderStore.getState()
      const isCurrentlySelected = selectedFolders.has(folder.id)

      const selection = isCurrentlySelected
        ? {
            workflowIds: Array.from(selectedWorkflows),
            folderIds: Array.from(selectedFolders),
          }
        : {
            workflowIds: [],
            folderIds: [folder.id],
          }

      e.dataTransfer.setData('sidebar-selection', JSON.stringify(selection))
      e.dataTransfer.effectAllowed = 'copyMove'

      const resources = buildDragResources(selection, workspaceId)
      if (resources.length > 0) {
        e.dataTransfer.setData(SIM_RESOURCES_DRAG_TYPE, JSON.stringify(resources))
      }

      const total = selection.folderIds.length + selection.workflowIds.length
      const ghostLabel = total > 1 ? `${folder.name} +${total - 1} more` : folder.name
      const icon = total === 1 ? { kind: 'folder' as const } : undefined
      const ghost = createSidebarDragGhost(ghostLabel, icon)
      void ghost.offsetHeight
      e.dataTransfer.setDragImage(ghost, ghost.offsetWidth / 2, ghost.offsetHeight / 2)
      dragGhostRef.current = ghost

      onItemDragStart(folder.parentId)
    },
    [folder.id, folder.name, folder.parentId, workspaceId, onItemDragStart]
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

  const {
    isOpen: isContextMenuOpen,
    position,
    menuRef,
    handleContextMenu: handleContextMenuBase,
    closeMenu,
    preventDismiss,
  } = useContextMenu()

  const captureSelectionState = useCallback(() => {
    const store = useFolderStore.getState()
    const isFolderSelected = store.selectedFolders.has(folder.id)

    if (!isFolderSelected) {
      // Replace selection with just this folder (Finder/Explorer pattern)
      store.clearAllSelection()
      store.selectFolder(folder.id)
    }

    const finalFolderSelection = useFolderStore.getState().selectedFolders
    const finalWorkflowSelection = useFolderStore.getState().selectedWorkflows

    const folderIds = Array.from(finalFolderSelection)
    const workflowIds = Array.from(finalWorkflowSelection)
    const isMixed = folderIds.length > 0 && workflowIds.length > 0

    const folderMap = getFolderMap(workspaceId)
    const workflows = getWorkflows(workspaceId)

    const names: string[] = []
    for (const id of folderIds) {
      const f = folderMap[id]
      if (f) names.push(f.name)
    }
    for (const id of workflowIds) {
      const w = workflows.find((wf) => wf.id === id)
      if (w) names.push(w.name)
    }

    capturedSelectionRef.current = {
      workflowIds,
      folderIds,
      isMixed,
      names,
    }

    const canDeleteAllFolders = folderIds.every((id) => canDeleteFolder(id))
    const canDeleteAllWorkflows = workflowIds.length === 0 || canDeleteWorkflows(workflowIds)
    setCanDeleteSelection(canDeleteAllFolders && canDeleteAllWorkflows)
    setCanDuplicateSelection(
      canDuplicateAny(
        workflows.filter((w) => finalWorkflowSelection.has(w.id)),
        folderIds,
        folderMap
      )
    )
  }, [folder.id, canDeleteFolder, canDeleteWorkflows])

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      captureSelectionState()
      handleContextMenuBase(e)
    },
    [captureSelectionState, handleContextMenuBase]
  )

  const {
    editingId,
    editValue,
    isSaving: isRenaming,
    inputRef,
    setEditValue,
    startRename,
    submitRename,
    handleKeyDown: handleRenameKeyDown,
  } = useInlineRename({
    onSave: (id, name) => updateFolderAsync({ workspaceId, id, updates: { name } }),
  })
  const isEditing = editingId !== null
  const handleStartEdit = useCallback(
    () => startRename(folder.id, folder.name),
    [startRename, folder.id, folder.name]
  )

  isEditingRef.current = isEditing

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (effectiveLocked || !hasEditRole || editPausedReason) return
      handleStartEdit()
    },
    [effectiveLocked, hasEditRole, editPausedReason, handleStartEdit]
  )

  const handleFolderSelect = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.stopPropagation()

      if (shouldPreventClickRef.current || isEditing) {
        e.preventDefault()
        return
      }

      const isModifierClick = e.shiftKey || e.metaKey || e.ctrlKey

      if (isModifierClick) {
        e.preventDefault()
        onFolderClick(folder.id, e.shiftKey, e.metaKey || e.ctrlKey)
        return
      }

      useFolderStore.getState().clearFolderSelection()
      handleToggleExpanded()
    },
    [handleToggleExpanded, shouldPreventClickRef, isEditing, onFolderClick, folder.id]
  )

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isEditing && e.target === e.currentTarget) handleExpandKeyDown(e)
  }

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

  const handleOpenDeleteModal = useCallback(() => {
    if (!capturedSelectionRef.current) return

    const { isMixed, names, folderIds } = capturedSelectionRef.current

    if (isMixed) {
      setDeleteItemType('mixed')
      setDeleteItemNames(names)
    } else if (folderIds.length > 1) {
      setDeleteItemType('folder')
      setDeleteItemNames(names)
    } else {
      setDeleteItemType('folder')
      setDeleteItemNames(folder.name)
    }

    setIsDeleteModalOpen(true)
  }, [folder.name])

  const handleConfirmDelete = useCallback(async () => {
    if (!capturedSelectionRef.current) return

    const { isMixed, folderIds } = capturedSelectionRef.current

    if (isMixed || folderIds.length > 1) {
      await handleDeleteSelection()
    } else {
      await handleDeleteThisFolder()
    }
  }, [handleDeleteSelection, handleDeleteThisFolder])

  const handleExport = useCallback(async () => {
    if (!capturedSelectionRef.current) return

    const { isMixed, workflowIds, folderIds } = capturedSelectionRef.current

    if (isMixed || folderIds.length > 1) {
      await handleExportSelection(workflowIds, folderIds)
    } else {
      await handleExportThisFolder()
    }
  }, [handleExportSelection, handleExportThisFolder])

  const handleDuplicate = useCallback(async () => {
    if (!capturedSelectionRef.current) return

    const { isMixed, workflowIds, folderIds } = capturedSelectionRef.current

    if (isMixed || folderIds.length > 1) {
      await handleDuplicateSelection(workflowIds, folderIds)
    } else {
      await handleDuplicateThisFolder()
    }
  }, [handleDuplicateSelection, handleDuplicateThisFolder])

  const isMixedSelection = useMemo(() => {
    return capturedSelectionRef.current?.isMixed ?? false
  }, [isContextMenuOpen])
  const contextMenuSelectedCount = capturedSelectionRef.current
    ? capturedSelectionRef.current.workflowIds.length +
      capturedSelectionRef.current.folderIds.length
    : 1

  const hasExportableContent = useMemo(() => {
    if (!capturedSelectionRef.current) return hasWorkflows
    const { workflowIds } = capturedSelectionRef.current
    return workflowIds.length > 0 || hasWorkflows
  }, [isContextMenuOpen, hasWorkflows])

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
      <div
        role='button'
        tabIndex={0}
        data-item-id={folder.id}
        aria-expanded={isExpanded}
        aria-label={`${folder.name} folder, ${isExpanded ? 'expanded' : 'collapsed'}`}
        className={cn(
          chipVariants({ active: isSelected || isContextMenuOpen, fullWidth: true }),
          rowActionsGroupClass,
          (isDragging || (isAnyDragActive && isSelected)) && 'opacity-50'
        )}
        onClick={handleFolderSelect}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
        draggable={!isEditing && !dragDisabled && !effectiveLocked}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <ChevronRight
          className={cn(disclosureChevronClass, isExpanded && 'rotate-90')}
          aria-hidden='true'
        />
        {isExpanded ? (
          <FolderOpen className={chipContentIconClass} aria-hidden='true' />
        ) : (
          <Folder className={chipContentIconClass} aria-hidden='true' />
        )}
        {isEditing ? (
          <input
            ref={inputRef}
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onKeyDown={handleRenameKeyDown}
            onBlur={() => void submitRename()}
            className={cn(INLINE_RENAME_INPUT_CLASS, 'flex-1')}
            maxLength={50}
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
          <div className='flex min-w-0 flex-1 items-center gap-2'>
            <div
              className='flex min-w-0 flex-1 items-center gap-1'
              onDoubleClick={handleDoubleClick}
            >
              <OverflowText label={folder.name} className='flex-1' />
            </div>
            <RowActions
              open={isContextMenuOpen}
              revealOnHover={!isAnyDragActive}
              indicator={
                folder.locked ? (
                  <Lock
                    className='size-4 text-[var(--text-icon)]'
                    role='img'
                    aria-label='Folder is locked'
                    aria-hidden={false}
                  />
                ) : undefined
              }
            >
              <SidebarRowAction
                aria-label={`Actions for ${folder.name}`}
                onPointerDown={handleMorePointerDown}
                onClick={handleMoreClick}
              >
                <MoreHorizontal className='size-4 text-[var(--text-icon)]' />
              </SidebarRowAction>
            </RowActions>
          </div>
        )}
      </div>

      <ContextMenu
        isOpen={isContextMenuOpen}
        position={position}
        menuRef={menuRef}
        onClose={closeMenu}
        onCopyId={!isMixedSelection && selectedFolders.size <= 1 ? handleCopyId : undefined}
        onRename={handleStartEdit}
        renameInputRef={inputRef}
        onCreate={handleCreateWorkflowInFolder}
        onCreateFolder={handleCreateFolderInFolder}
        onDuplicate={handleDuplicate}
        onExport={handleExport}
        onDelete={handleOpenDeleteModal}
        onMove={hasEditRole ? handleMove : undefined}
        moveOptions={moveOptions}
        disableMove={effectiveLocked}
        showCreate={hasEditRole && !isMixedSelection && selectedFolders.size <= 1}
        showCreateFolder={hasEditRole && !isMixedSelection && selectedFolders.size <= 1}
        showRename={hasEditRole && !isMixedSelection && selectedFolders.size <= 1}
        showDuplicate={hasEditRole}
        duplicateDisabledReason={
          !canDuplicateSelection
            ? 'Unlock the containing folder to duplicate'
            : hasExportableContent
              ? undefined
              : 'This folder has no workflows'
        }
        showExport
        disableRename={effectiveLocked}
        disableCreate={effectiveLocked || createWorkflowMutation.isPending}
        disableCreateFolder={effectiveLocked || isCreatingFolder}
        disableDuplicate={isDuplicatingSelection || !hasExportableContent || !canDuplicateSelection}
        disableExport={isExporting || !hasExportableContent}
        exportDisabledReason={hasExportableContent ? undefined : 'This folder has no workflows'}
        showDelete={hasEditRole}
        disableDelete={effectiveLocked || !canDeleteSelection}
        deleteDisabledReason={
          effectiveLocked
            ? 'Unlock to delete'
            : canDeleteSelection
              ? undefined
              : 'A workspace keeps at least one workflow'
        }
        editPausedReason={editPausedReason}
        onToggleLock={handleToggleLock}
        showLock={hasAdminRole && !isMixedSelection && selectedFolders.size <= 1}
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
        itemName={deleteItemNames}
      />
    </>
  )
})
