'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { getErrorMessage } from '@sim/utils/errors'
import { parseAsString, useQueryStates } from 'nuqs'
import { workspacePath } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { usePageCommands } from '@/app/(product)/_components/command-menu/page-commands'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import {
  descendantIndex,
  folderLocation,
  folderPath,
  folderRowId,
  moveDestinations,
  parseRowId,
  type SortEntry,
  scopeItems,
  selectionAction,
  sortEntries,
  splitRowIds,
} from '@/app/(product)/_components/workspace/resource-table/folder-tree'
import {
  folderHref,
  folderTrail,
  sortActions,
} from '@/app/(product)/_components/workspace/resource-table/list-menus'
import {
  type ResourceColumn,
  type ResourceRow,
  ResourceTable,
} from '@/app/(product)/_components/workspace/resource-table/resource-table'
import {
  type RowMove,
  useResourceDrag,
} from '@/app/(product)/_components/workspace/resource-table/use-resource-drag'
import { useResourceSelection } from '@/app/(product)/_components/workspace/resource-table/use-resource-selection'
import {
  GlobalCommandsProvider,
  useRegisterGlobalCommands,
} from '@/app/(product)/_components/workspace/workflows/global-commands/global-commands'
import {
  LAST_WORKFLOW_REASON,
  useWorkflowListOperations,
  workflowEditorPath,
} from '@/app/(product)/_components/workspace/workflows/workflows-route/operations'
import {
  LiveWorkspacePage,
  RecordButton,
  useWorkspaceNavigation,
  WorkspaceRecordPage,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  type ResourceFolder,
  SEARCH_DEBOUNCE_MS,
  useDebouncedSearchSetter,
  useFolderParam,
  useFolders,
  useInlineRename,
  useSearchFilterValue,
  useUpdateFolder,
  useUrlSort,
} from '@/app/(product)/_lib/data/folders'
import { usePinItem, usePinnedIds, useUnpinItem } from '@/app/(product)/_lib/data/pins'
import {
  canDuplicateAny,
  createCommand,
  createSortParams,
  isFolderEffectivelyLocked,
  isFolderOrAncestorLocked,
  isWorkflowEffectivelyLocked,
  useCanDelete,
  useDeleteSelection,
  useExportWorkflows,
  useUpdateWorkflow,
  useUserPermissionsContext,
  useWorkflows,
  useWorkspaceWorkflowsRoom,
  type WorkflowMetadata,
} from '@/app/(product)/_lib/data/workflows'
import { useDownloadWorkflowCode } from '@/app/(product)/_lib/data/workflows/code'
import { platformHref } from '@/app/(product)/_lib/navigation'
import { copyIdAction, openInNewTabAction, pinAction } from '@/app/(product)/_lib/shared/row-links'
import { formatRelativeTime } from '@/app/(product)/_lib/shared/time'

const ROOT_LABEL = 'Workflows'
const ROW_MIME = 'application/x-sim-workspace-workflow-rows'
const EMPTY_WORKFLOWS: WorkflowMetadata[] = []
const EMPTY_FOLDERS: ResourceFolder[] = []
const NO_IDS: string[] = []
/** Legacy's rename inputs: a workflow's name takes 100 characters, a folder's 50. */
const WORKFLOW_NAME_MAX = 100
const FOLDER_NAME_MAX = 50

const SORT_COLUMNS = ['name', 'created', 'updated'] as const
/** A clean URL lists the most recently updated first, as Tables does. */
const sortParams = createSortParams(SORT_COLUMNS, { column: 'updated', direction: 'desc' })
const listParsers = { search: parseAsString.withDefault('') }
/** Search and sort are view state: clean URLs, no back-stack churn. */
const URL_KEYS = { history: 'replace', clearOnDefault: true } as const

const SORTS = [
  { id: 'name', label: 'Name' },
  { id: 'created', label: 'Created' },
  { id: 'updated', label: 'Last updated' },
] as const
const COLUMNS: readonly ResourceColumn[] = [
  { id: 'created', label: 'Created', dropOrder: 1 },
  { id: 'updated', label: 'Last updated', dropOrder: 3 },
]
const LOCATION_COLUMN: ResourceColumn = { id: 'location', label: 'Location', dropOrder: 2 }

type Item =
  | { kind: 'workflow'; workflow: WorkflowMetadata }
  | { kind: 'folder'; folder: ResourceFolder }

/** The rows a delete removes, named in the order the reader picked them. */
interface DeleteTarget {
  workflowIds: string[]
  folderIds: string[]
  names: string[]
  /** The open folder, deleted from its crumb: the list then steps up to its parent. */
  openFolder?: ResourceFolder
}

function timeOf(value: Date | string) {
  return new Date(value).getTime()
}

/** Legacy's delete modal, in words: its title by what is selected and how many. */
function deleteTitle(target: DeleteTarget) {
  const count = target.workflowIds.length + target.folderIds.length
  if (count === 1 && target.names.length === 1) return `Delete ${target.names[0]}`
  if (target.workflowIds.length && target.folderIds.length) return `Delete ${count} items`
  if (target.folderIds.length) return `Delete ${count} folders`
  return `Delete ${count} workflows`
}

/** Only the consequence: what stops working, and how to bring it back. */
function deleteDescription(target: DeleteTarget) {
  const multiple = target.workflowIds.length + target.folderIds.length > 1
  const subject = multiple ? 'them' : 'it'
  const warning = target.folderIds.length
    ? `Everything inside ${subject} is deleted too`
    : multiple
      ? 'Their APIs, chats, schedules, and triggers stop working'
      : 'Its API, chat, schedules, and triggers stop working'
  const redeploy = target.folderIds.length === 0 ? ', then redeploy' : ''
  return `${warning}. Restore ${subject} from Recently deleted in Settings${redeploy}`
}

interface NewWorkflowShortcutProps {
  onCreate: () => void
}

/** Legacy's Mod+Shift+P: a new workflow, as the sidebar's command creates one. */
function NewWorkflowShortcut({ onCreate }: NewWorkflowShortcutProps) {
  useRegisterGlobalCommands(() => [createCommand({ id: 'add-workflow', handler: onCreate })])
  return null
}

interface WorkflowsRouteProps {
  workspaceId: string
}

/**
 * The workspace's workflows and workflow folders as one list. Folders open in place and workflows
 * open the editor; search spans every folder. Every command the legacy sidebar offers on a
 * workflow or folder works here (create, rename, lock, duplicate, export, import, move, delete with
 * the last-workflow rule), alongside pins, moves by drag and the selection's bulk commands.
 */
export function WorkflowsRoute({ workspaceId }: WorkflowsRouteProps) {
  const { search: searchParams } = useWorkspaceNavigation()
  const now = useMinuteClock()
  const permissions = useUserPermissionsContext()
  const canEdit = permissions.canEdit
  const canAdmin = permissions.canAdmin

  const workflowsQuery = useWorkflows(workspaceId)
  useWorkspaceWorkflowsRoom(workspaceId)
  const allWorkflows = workflowsQuery.data ?? EMPTY_WORKFLOWS
  const workflows = useMemo(
    () => allWorkflows.filter((workflow) => workflow.workspaceId === workspaceId),
    [allWorkflows, workspaceId]
  )
  const foldersQuery = useFolders(workspaceId, { resourceType: 'workflow' })
  const folders = foldersQuery.data ?? EMPTY_FOLDERS
  const foldersResolved = foldersQuery.data !== undefined && !foldersQuery.isPlaceholderData
  const folderById = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders])
  const folderMap = useMemo(() => Object.fromEntries(folderById), [folderById])
  const workflowById = useMemo(
    () => new Map(workflows.map((workflow) => [workflow.id, workflow])),
    [workflows]
  )
  const descendants = useMemo(() => descendantIndex(folders), [folders])
  /** Folders holding a workflow anywhere beneath them: only those can be duplicated or exported. */
  const nonEmptyFolders = useMemo(() => {
    const result = new Set<string>()
    for (const workflow of workflows) {
      for (const folder of folderPath(folderById, workflow.folderId)) result.add(folder.id)
    }
    return result
  }, [workflows, folderById])
  const [folderId, setFolderId] = useFolderParam(foldersResolved ? folderById : null)
  const pinnedWorkflows = usePinnedIds(workspaceId, 'workflow')
  const pinnedFolders = usePinnedIds(workspaceId, 'folder')
  const pinItem = usePinItem()
  const unpinItem = useUnpinItem()

  const updateWorkflow = useUpdateWorkflow()
  const updateFolder = useUpdateFolder()
  const ops = useWorkflowListOperations(workspaceId)
  const { canDeleteWorkflows } = useCanDelete({ workspaceId })
  const { isExporting: exporting, exportWorkflows } = useExportWorkflows(workspaceId)
  const downloadCode = useDownloadWorkflowCode()

  const [filters, setFilters] = useQueryStates(listParsers, URL_KEYS)
  const { sort, dir, onSort } = useUrlSort(sortParams, URL_KEYS)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setFilters({ search: value }, options)
  )
  const search = useSearchFilterValue(filters.search, SEARCH_DEBOUNCE_MS)
  const searching = search.trim().length > 0

  const [confirm, setConfirm] = useState<DeleteTarget | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<ResourceFolder | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const deleteSelection = useDeleteSelection({
    workspaceId,
    workflowIds: confirm?.workflowIds ?? NO_IDS,
    folderIds: confirm?.folderIds ?? NO_IDS,
  })

  const openFolder = useCallback(
    (id: string | null) => {
      setSearch('')
      setFolderId(id)
    },
    [setFolderId, setSearch]
  )

  const listRename = useInlineRename({
    onSave: (rowId, name) => {
      const row = parseRowId(rowId)
      if (row.kind === 'folder')
        return updateFolder
          .mutateAsync({ workspaceId, id: row.id, updates: { name } })
          .catch((error: unknown) => {
            toast.error(getErrorMessage(error, 'Failed to rename folder'))
            throw error
          })
      return updateWorkflow
        .mutateAsync({ workspaceId, workflowId: row.id, metadata: { name } })
        .catch((error: unknown) => {
          toast.error(getErrorMessage(error, 'Failed to rename workflow'))
          throw error
        })
    },
  })

  const items = useMemo(() => {
    const parentOfWorkflow = (workflow: WorkflowMetadata) => {
      const parent = workflow.folderId ?? null
      return !foldersResolved || !parent || folderById.has(parent) ? parent : null
    }
    const shownFolders = scopeItems(folders, {
      folderId,
      search,
      parentOf: (folder) => folder.parentId ?? null,
      searchText: (folder) => [folder.name],
    })
    const shownWorkflows = scopeItems(workflows, {
      folderId,
      search,
      parentOf: parentOfWorkflow,
      searchText: (workflow) => [workflow.name],
    })
    const keyOf = (name: string, created: Date, updated: Date) =>
      sort === 'created' ? timeOf(created) : sort === 'updated' ? timeOf(updated) : name
    const entries: SortEntry<Item>[] = [
      ...shownFolders.map((folder) => ({
        item: { kind: 'folder' as const, folder },
        pinned: !searching && pinnedFolders.has(folder.id),
        name: folder.name,
        key: keyOf(folder.name, folder.createdAt, folder.updatedAt),
      })),
      ...shownWorkflows.map((workflow) => ({
        item: { kind: 'workflow' as const, workflow },
        pinned: !searching && pinnedWorkflows.has(workflow.id),
        name: workflow.name,
        key: keyOf(workflow.name, workflow.createdAt, workflow.lastModified),
      })),
    ]
    return sortEntries(entries, dir).map((entry) => entry.item)
  }, [
    folders,
    workflows,
    folderId,
    search,
    searching,
    folderById,
    foldersResolved,
    pinnedFolders,
    pinnedWorkflows,
    sort,
    dir,
  ])

  const rowIds = useMemo(
    () =>
      items.map((item) =>
        item.kind === 'folder' ? folderRowId(item.folder.id) : item.workflow.id
      ),
    [items]
  )

  /** Every workflow a delete would archive: the ones picked and the ones inside picked folders. */
  const affectedWorkflowIds = (workflowIds: readonly string[], folderIds: readonly string[]) => {
    const inFolders = new Set(folderIds)
    for (const id of folderIds)
      for (const nested of descendants.get(id) ?? []) inFolders.add(nested)
    const affected = new Set(workflowIds)
    for (const workflow of workflows)
      if (workflow.folderId && inFolders.has(workflow.folderId)) affected.add(workflow.id)
    return [...affected]
  }

  const isRowLocked = (rowId: string) => {
    const row = parseRowId(rowId)
    return row.kind === 'folder'
      ? isFolderEffectivelyLocked(folderById.get(row.id), folderMap)
      : isWorkflowEffectivelyLocked(workflowById.get(row.id), folderMap)
  }

  /** Why a delete cannot run, or `undefined` when it can. */
  const deleteBlock = (workflowIds: readonly string[], folderIds: readonly string[]) => {
    if (!canEdit) return 'You need edit access to delete.'
    if (
      workflowIds.some((id) => isRowLocked(id)) ||
      folderIds.some((id) => isRowLocked(folderRowId(id)))
    )
      return workflowIds.length + folderIds.length > 1
        ? 'Unlock the selected items to delete them.'
        : 'Unlock it to delete it.'
    const affected = affectedWorkflowIds(workflowIds, folderIds)
    if (affected.length > 0 && !canDeleteWorkflows(affected)) return LAST_WORKFLOW_REASON
    return undefined
  }

  const requestDelete = (
    workflowIds: string[],
    folderIds: string[],
    openFolderTarget?: ResourceFolder
  ) => {
    if (!workflowIds.length && !folderIds.length) return
    const blocked = deleteBlock(workflowIds, folderIds)
    if (blocked) {
      toast.error(blocked)
      return
    }
    setConfirm({
      workflowIds,
      folderIds,
      names: [
        ...folderIds.flatMap((id) => folderById.get(id)?.name ?? []),
        ...workflowIds.flatMap((id) => workflowById.get(id)?.name ?? []),
      ],
      openFolder: openFolderTarget,
    })
  }

  const requestBulkDelete = () => {
    const { folderIds, resourceIds } = splitRowIds(selection.selected)
    requestDelete(resourceIds, folderIds)
  }

  const selection = useResourceSelection({
    rowIds,
    onDelete: canEdit ? requestBulkDelete : undefined,
    keyboardBlocked: listRename.editingId !== null || confirm !== null || renamingFolder !== null,
  })

  const moveRows = (move: RowMove, target: string | null) => {
    const destination = target ? folderById.get(target) : undefined
    if (destination && isFolderEffectivelyLocked(destination, folderMap)) {
      toast.error(`${destination.name} is locked`)
      return
    }
    let lockedCount = 0
    const workflowIds = move.resourceIds.filter((id) => {
      const workflow = workflowById.get(id)
      if (!workflow || (workflow.folderId ?? null) === target) return false
      if (isWorkflowEffectivelyLocked(workflow, folderMap)) {
        lockedCount += 1
        return false
      }
      return true
    })
    const folderIds = move.folderIds.filter((id) => {
      const folder = folderById.get(id)
      if (!folder || (folder.parentId ?? null) === target) return false
      if (target && (id === target || descendants.get(id)?.has(target))) return false
      if (isFolderEffectivelyLocked(folder, folderMap)) {
        lockedCount += 1
        return false
      }
      return true
    })
    if (lockedCount)
      toast.error(
        lockedCount === 1
          ? 'A locked item was not moved.'
          : `${lockedCount} locked items were not moved.`
      )
    if (!workflowIds.length && !folderIds.length) return
    selection.clear()
    void ops.moveInto(workflowIds, folderIds, target)
  }

  const drag = useResourceDrag({
    mime: ROW_MIME,
    enabled: canEdit,
    renamingId: listRename.editingId,
    canDrag: (rowId) => !isRowLocked(rowId),
    rowIds,
    selection: canEdit ? selection : undefined,
    parentOf: (rowId) => {
      const row = parseRowId(rowId)
      return row.kind === 'folder'
        ? folderById.get(row.id)?.parentId
        : workflowById.get(row.id)?.folderId
    },
    descendants,
    labelOf: (rowId) => {
      const row = parseRowId(rowId)
      return row.kind === 'folder'
        ? (folderById.get(row.id)?.name ?? 'Folder')
        : (workflowById.get(row.id)?.name ?? 'Workflow')
    },
    onMove: moveRows,
    currentFolderId: folderId,
    bodyFolderId: searching ? undefined : folderId,
    onNavigate: (id, options) => setFolderId(id, options),
  })

  const currentFolder = folderId ? folderById.get(folderId) : undefined
  /**
   * The URL decides the page's frame, so an open folder's never waits for the folder to be read. When
   * it cannot be, the tabs stay as the way back.
   */
  const inFolder = folderId !== null && !foldersQuery.isLoadingError
  const currentLocked = isFolderEffectivelyLocked(currentFolder, folderMap)

  const createFolderIn = async (parentId: string | null) => {
    const folder = await ops.createFolder(parentId)
    if (!folder) return
    if (parentId !== folderId) openFolder(parentId)
    else setSearch('')
    listRename.startRename(folderRowId(folder.id), folder.name)
  }

  const editorHref = (workflowId: string) =>
    platformHref(workflowEditorPath(workspaceId, workflowId), searchParams)

  const togglePin = (resourceType: 'workflow' | 'folder', id: string, pinned: boolean) =>
    (pinned ? unpinItem : pinItem).mutate({ workspaceId, resourceType, resourceId: id })

  const toggleWorkflowLock = (workflow: WorkflowMetadata) => {
    if (isFolderOrAncestorLocked(workflow.folderId, folderMap)) return
    updateWorkflow.mutate(
      { workspaceId, workflowId: workflow.id, metadata: { locked: !workflow.locked } },
      { onError: (error) => toast.error(getErrorMessage(error, 'Failed to update the lock')) }
    )
  }

  const toggleFolderLock = (folder: ResourceFolder) => {
    if (isFolderOrAncestorLocked(folder.parentId, folderMap)) return
    updateFolder.mutate(
      { workspaceId, id: folder.id, updates: { locked: !folder.locked } },
      { onError: (error) => toast.error(getErrorMessage(error, 'Failed to update the lock')) }
    )
  }

  const hasExportable = (workflowIds: readonly string[], folderIds: readonly string[]) =>
    workflowIds.length > 0 || folderIds.some((id) => nonEmptyFolders.has(id))

  /** Whether a locked folder above every selected item makes the server refuse to duplicate them. */
  const duplicateLocked = (workflowIds: readonly string[], folderIds: readonly string[]) =>
    !canDuplicateAny(
      workflowIds.flatMap((id) => workflowById.get(id) ?? []),
      folderIds,
      folderMap
    )

  const lockActions = (options: {
    locked: boolean
    inherited: boolean
    noun: 'workflow' | 'folder'
    onToggle: () => void
  }): MenuAction => ({
    id: 'lock',
    label: options.locked ? 'Unlock' : 'Lock',
    icon: options.locked ? 'unlock' : 'lock',
    disabled: !canAdmin || options.inherited,
    disabledReason: !canAdmin
      ? 'Only workspace admins can lock or unlock'
      : options.inherited
        ? `A folder above this ${options.noun} is locked`
        : undefined,
    onSelect: options.onToggle,
  })

  const deleteAction = (
    workflowIds: string[],
    folderIds: string[],
    label: string,
    options: { pending?: boolean } = {}
  ): MenuAction => {
    const blocked = canEdit ? deleteBlock(workflowIds, folderIds) : undefined
    return {
      id: 'delete',
      label,
      icon: 'trash',
      destructive: true,
      separatorBefore: true,
      disabled: !canEdit || blocked !== undefined || options.pending,
      disabledReason: blocked,
      onSelect: () => requestDelete(workflowIds, folderIds),
    }
  }

  const selectionMove = (folderIds: readonly string[], workflowIds: readonly string[]) =>
    ({
      id: 'move',
      label: selectionAction('Move', folderIds.length + workflowIds.length, 'Move to'),
      icon: 'arrow-right',
      children: moveDestinations({
        folders,
        rootLabel: ROOT_LABEL,
        exclude: folderIds,
        descendants,
        onMove: (target) =>
          moveRows({ folderIds: [...folderIds], resourceIds: [...workflowIds] }, target),
      }),
    }) satisfies MenuAction

  const multiActions = (): MenuAction[] => {
    const { folderIds, resourceIds } = splitRowIds(selection.selected)
    const count = selection.selected.size
    const exportable = hasExportable(resourceIds, folderIds)
    return [
      {
        id: 'export',
        label: selectionAction('Export', count),
        icon: 'I049',
        disabled: !canEdit || exporting || !exportable,
        onSelect: () => void exportWorkflows(resourceIds, folderIds),
      },
      {
        id: 'duplicate',
        label: selectionAction('Duplicate', count),
        icon: 'duplicate',
        disabled:
          !canEdit || ops.isDuplicating || !exportable || duplicateLocked(resourceIds, folderIds),
        disabledReason:
          canEdit && duplicateLocked(resourceIds, folderIds)
            ? 'Unlock the containing folder to duplicate'
            : undefined,
        onSelect: () => void ops.duplicate(resourceIds, folderIds),
      },
      ...(canEdit ? [selectionMove(folderIds, resourceIds)] : []),
      deleteAction(resourceIds, folderIds, selectionAction('Delete', count)),
    ]
  }

  const workflowActions = (workflow: WorkflowMetadata): MenuAction[] => {
    if (selection.selected.size > 1 && selection.selected.has(workflow.id)) return multiActions()
    const pinned = pinnedWorkflows.has(workflow.id)
    const locked = isWorkflowEffectivelyLocked(workflow, folderMap)
    const inherited = isFolderOrAncestorLocked(workflow.folderId, folderMap)
    return [
      pinAction(pinned, () => togglePin('workflow', workflow.id, pinned)),
      openInNewTabAction(editorHref(workflow.id)),
      copyIdAction(workflow.id),
      {
        id: 'export',
        label: 'Export',
        icon: 'I049',
        disabled: !canEdit || exporting,
        onSelect: () => void exportWorkflows([workflow.id], []),
      },
      {
        id: 'download-code',
        label: 'Download as code',
        icon: 'code',
        disabled: downloadCode.isDownloading,
        onSelect: () => void downloadCode.downloadWorkflowCode(workflow),
      },
      {
        id: 'duplicate',
        label: 'Duplicate',
        icon: 'duplicate',
        disabled: !canEdit || ops.isDuplicating || duplicateLocked([workflow.id], []),
        disabledReason:
          canEdit && duplicateLocked([workflow.id], [])
            ? 'Unlock the containing folder to duplicate'
            : undefined,
        onSelect: () => void ops.duplicate([workflow.id], []),
      },
      {
        id: 'rename',
        label: 'Rename',
        icon: 'I036',
        disabled: !canEdit || locked,
        disabledReason: canEdit && locked ? 'Unlock it to rename it' : undefined,
        onSelect: () => listRename.startRename(workflow.id, workflow.name),
      },
      ...(canEdit && !locked ? [selectionMove([], [workflow.id])] : []),
      lockActions({
        locked,
        inherited,
        noun: 'workflow',
        onToggle: () => toggleWorkflowLock(workflow),
      }),
      deleteAction([workflow.id], [], 'Delete'),
    ]
  }

  /** What keeps a folder's commands from being used, in its row's menu and on its own page. */
  const folderStates = (folder: ResourceFolder) => {
    const locked = isFolderEffectivelyLocked(folder, folderMap)
    const emptyReason = nonEmptyFolders.has(folder.id) ? undefined : 'This folder has no workflows'
    return {
      locked,
      lockedReason: locked ? 'Unlock the folder first' : undefined,
      /** Locked by a folder above it, which is where it unlocks. */
      inherited: isFolderOrAncestorLocked(folder.parentId, folderMap),
      emptyReason,
      duplicateReason:
        emptyReason ??
        (duplicateLocked([], [folder.id])
          ? 'Unlock the containing folder to duplicate'
          : undefined),
    }
  }

  const folderActions = (folder: ResourceFolder): MenuAction[] => {
    if (selection.selected.size > 1 && selection.selected.has(folderRowId(folder.id)))
      return multiActions()
    const pinned = pinnedFolders.has(folder.id)
    const states = folderStates(folder)
    const { locked, inherited } = states
    const lockedReason = canEdit ? states.lockedReason : undefined
    return [
      pinAction(pinned, () => togglePin('folder', folder.id, pinned)),
      openInNewTabAction(hrefFor(folder.id)),
      copyIdAction(folder.id),
      {
        id: 'export',
        label: 'Export',
        icon: 'I049',
        disabled: !canEdit || exporting || states.emptyReason !== undefined,
        disabledReason: canEdit ? states.emptyReason : undefined,
        onSelect: () => void exportWorkflows([], [folder.id]),
      },
      {
        id: 'duplicate',
        label: 'Duplicate',
        icon: 'duplicate',
        disabled: !canEdit || ops.isDuplicating || states.duplicateReason !== undefined,
        disabledReason: canEdit ? states.duplicateReason : undefined,
        onSelect: () => void ops.duplicate([], [folder.id]),
      },
      ...(canEdit
        ? [
            {
              id: 'new-workflow',
              label: 'New workflow',
              icon: 'I074' as const,
              disabled: locked || ops.isCreatingWorkflow,
              disabledReason: lockedReason,
              onSelect: () => ops.createWorkflow(folder.id),
            },
            {
              id: 'new-folder',
              label: 'New folder',
              icon: 'I100' as const,
              disabled: locked || ops.isCreatingFolder,
              disabledReason: lockedReason,
              onSelect: () => void createFolderIn(folder.id),
            },
          ]
        : []),
      {
        id: 'rename',
        label: 'Rename',
        icon: 'I036',
        disabled: !canEdit || locked,
        disabledReason: lockedReason,
        onSelect: () => listRename.startRename(folderRowId(folder.id), folder.name),
      },
      ...(canEdit && !locked ? [selectionMove([folder.id], [])] : []),
      lockActions({ locked, inherited, noun: 'folder', onToggle: () => toggleFolderLock(folder) }),
      deleteAction([], [folder.id], 'Delete'),
    ]
  }

  const rows: ResourceRow[] = items.map((item) => {
    if (item.kind === 'folder') {
      const { folder } = item
      return {
        id: folderRowId(folder.id),
        name: folder.name,
        folder: true,
        pinned: pinnedFolders.has(folder.id),
        locked: isFolderEffectivelyLocked(folder, folderMap),
        onOpen: () => openFolder(folder.id),
        cells: {
          created: formatRelativeTime(timeOf(folder.createdAt), now),
          updated: formatRelativeTime(timeOf(folder.updatedAt), now),
          location: searching && folderLocation(folderById, folder.parentId, ROOT_LABEL),
        },
      }
    }
    const { workflow } = item
    return {
      id: workflow.id,
      name: workflow.name,
      pinned: pinnedWorkflows.has(workflow.id),
      locked: isWorkflowEffectivelyLocked(workflow, folderMap),
      href: editorHref(workflow.id),
      cells: {
        created: formatRelativeTime(timeOf(workflow.createdAt), now),
        updated: formatRelativeTime(timeOf(workflow.lastModified), now),
        location: searching && folderLocation(folderById, workflow.folderId, ROOT_LABEL),
      },
    }
  })
  const columns = searching ? [...COLUMNS, LOCATION_COLUMN] : COLUMNS

  const hrefFor = (id: string | null) =>
    folderHref(workspacePath(workspaceId, 'workflows'), searchParams, id)
  const createBlocked = !canEdit || currentLocked

  usePageCommands(
    createBlocked
      ? []
      : [
          {
            id: 'workflows-new-workflow',
            label: 'New workflow',
            run: () => {
              if (!ops.isCreatingWorkflow) ops.createWorkflow(folderId)
            },
          },
          {
            id: 'workflows-new-folder',
            label: 'New folder',
            run: () => {
              if (!ops.isCreatingFolder) void createFolderIn(folderId)
            },
          },
          {
            id: 'workflows-import',
            label: 'Import',
            run: () => {
              if (!ops.isImporting) fileInput.current?.click()
            },
          },
        ]
  )

  const createActions: MenuAction[] = canEdit
    ? [
        {
          id: 'new-workflow',
          label: 'New workflow',
          icon: 'I074',
          disabled: currentLocked || ops.isCreatingWorkflow,
          onSelect: () => ops.createWorkflow(folderId),
        },
        {
          id: 'new-folder',
          label: 'New folder',
          icon: 'I100',
          disabled: currentLocked || ops.isCreatingFolder,
          onSelect: () => void createFolderIn(folderId),
        },
      ]
    : []

  const searchField = (
    <SearchField
      variant='quiet'
      label='Search workflows'
      placeholder='Search workflows…'
      value={filters.search}
      onValueChange={setSearch}
    />
  )
  const currentStates = currentFolder && folderStates(currentFolder)
  const currentDeleteReason = currentFolder && deleteBlock([], [currentFolder.id])
  const controls = (
    <>
      <Menu
        label='Sort workflows'
        icon='I050'
        triggerSize='default'
        align='end'
        actions={sortActions({ columns: SORTS, sort, dir, onSort })}
      />
      {canEdit && currentFolder && currentStates && (
        <Button
          iconLeft='I049'
          disabled={exporting || currentStates.emptyReason !== undefined}
          disabledReason={currentStates.emptyReason}
          onClick={() => void exportWorkflows([], [currentFolder.id])}
        >
          Export
        </Button>
      )}
      {canEdit && (
        <Button
          iconLeft='I117'
          disabled={currentLocked || ops.isImporting}
          onClick={() => fileInput.current?.click()}
        >
          {ops.isImporting ? 'Importing…' : 'Import'}
        </Button>
      )}
      {canEdit && (
        <Button
          iconLeft='I100'
          disabled={currentLocked || ops.isCreatingFolder}
          onClick={() => void createFolderIn(folderId)}
        >
          New folder
        </Button>
      )}
      {canEdit && (
        <Button
          iconLeft='I074'
          disabled={currentLocked || ops.isCreatingWorkflow}
          onClick={() => ops.createWorkflow(folderId)}
        >
          New workflow
        </Button>
      )}
    </>
  )

  const failedRead = [workflowsQuery, foldersQuery].find(
    (query) => query.isError && query.data === undefined
  )
  const read: WorkspaceRead = failedRead
    ? {
        status: 'error',
        message: 'Workflows could not be loaded.',
        retrying: failedRead.isFetching,
        onRetry: () => void failedRead.refetch(),
      }
    : workflowsQuery.isPending ||
        workflowsQuery.isPlaceholderData ||
        !foldersResolved ||
        permissions.isLoading
      ? { status: 'pending' }
      : { status: 'ready' }
  /** The table holds its header and toolbar while its rows load, so pending replaces nothing. */
  const shownRead = read.status === 'pending' ? undefined : read

  const empty = searching
    ? 'No matching workflows'
    : folderId
      ? 'This folder is empty'
      : 'No workflows yet'

  const editingKind = listRename.editingId ? parseRowId(listRename.editingId).kind : null
  const nameMax = editingKind === 'folder' ? FOLDER_NAME_MAX : WORKFLOW_NAME_MAX
  const bulk = splitRowIds(selection.selected)

  const openFolderActions = canEdit && currentFolder && currentStates && (
    <>
      <RecordButton
        label='Duplicate'
        icon='duplicate'
        disabled={ops.isDuplicating || currentStates.duplicateReason !== undefined}
        disabledReason={currentStates.duplicateReason}
        onClick={() => void ops.duplicate([], [currentFolder.id])}
      />
      <RecordButton
        label='Rename'
        icon='I036'
        disabled={currentStates.locked}
        disabledReason={currentStates.lockedReason}
        onClick={() => setRenamingFolder(currentFolder)}
      />
      {canAdmin && (
        <RecordButton
          label={currentStates.locked ? 'Unlock' : 'Lock'}
          icon={currentStates.locked ? 'unlock' : 'lock'}
          disabled={currentStates.inherited}
          disabledReason={
            currentStates.inherited ? 'A folder above this folder is locked' : undefined
          }
          onClick={() => toggleFolderLock(currentFolder)}
        />
      )}
      <RecordButton
        label='Delete'
        icon='trash'
        destructive
        disabled={currentDeleteReason !== undefined}
        disabledReason={currentDeleteReason}
        onClick={() => requestDelete([], [currentFolder.id], currentFolder)}
      />
    </>
  )

  const trail = (
    <Breadcrumbs
      label='Location'
      items={folderTrail({
        rootLabel: ROOT_LABEL,
        chain: folderPath(folderById, folderId),
        hrefFor,
        drop: drag.crumb,
      })}
    />
  )
  const listPage = (
    <>
      <GlobalCommandsProvider>
        <NewWorkflowShortcut
          onCreate={() => {
            if (!createBlocked && !ops.isCreatingWorkflow) ops.createWorkflow(folderId)
          }}
        />
      </GlobalCommandsProvider>
      <ResourceTable
        bounded
        label='Workflows'
        columns={columns}
        rows={rows}
        pending={read.status === 'pending'}
        search={searchField}
        controls={controls}
        rowActions={(row) => {
          const parsed = parseRowId(row.id)
          if (parsed.kind === 'folder') {
            const folder = folderById.get(parsed.id)
            return folder ? folderActions(folder) : []
          }
          const workflow = workflowById.get(parsed.id)
          return workflow ? workflowActions(workflow) : []
        }}
        backgroundActions={createActions}
        selection={canEdit ? selection : undefined}
        bulkActions={
          canEdit
            ? [
                {
                  id: 'export',
                  label: 'Export',
                  icon: 'I049',
                  disabled: exporting || !hasExportable(bulk.resourceIds, bulk.folderIds),
                  onSelect: () => void exportWorkflows(bulk.resourceIds, bulk.folderIds),
                },
                {
                  id: 'duplicate',
                  label: 'Duplicate',
                  icon: 'duplicate',
                  disabled:
                    ops.isDuplicating ||
                    !hasExportable(bulk.resourceIds, bulk.folderIds) ||
                    duplicateLocked(bulk.resourceIds, bulk.folderIds),
                  disabledReason: !hasExportable(bulk.resourceIds, bulk.folderIds)
                    ? 'The selected folders have no workflows'
                    : duplicateLocked(bulk.resourceIds, bulk.folderIds)
                      ? 'Unlock the containing folder to duplicate'
                      : undefined,
                  onSelect: () => void ops.duplicate(bulk.resourceIds, bulk.folderIds),
                },
                selectionMove(bulk.folderIds, bulk.resourceIds),
                deleteAction(bulk.resourceIds, bulk.folderIds, 'Delete', {
                  pending: deleteSelection.isDeleting,
                }),
              ]
            : undefined
        }
        rename={
          listRename.editingId
            ? {
                rowId: listRename.editingId,
                value: listRename.editValue,
                saving: listRename.isSaving,
                onChange: (value) => listRename.setEditValue(value.slice(0, nameMax)),
                onSubmit: () => void listRename.submitRename(),
                onCancel: listRename.cancelRename,
              }
            : null
        }
        drag={drag}
        empty={empty}
      />
      <input
        ref={fileInput}
        type='file'
        accept='.json,.zip'
        multiple
        hidden
        disabled={createBlocked || ops.isImporting}
        onChange={(event) => void ops.importFiles(event, folderId)}
      />
      <AlertDialog
        target={confirm}
        onClose={() => setConfirm(null)}
        title={deleteTitle}
        description={deleteDescription}
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (target) => {
          await deleteSelection.handleDeleteSelection()
          selection.clear()
          if (target.openFolder && folderId === target.openFolder.id)
            setFolderId(target.openFolder.parentId, { history: 'replace' })
        }}
      />
      <RenameDialog
        target={renamingFolder}
        noun='folder'
        maxLength={FOLDER_NAME_MAX}
        onClose={() => setRenamingFolder(null)}
        onRename={(id, name) => updateFolder.mutateAsync({ workspaceId, id, updates: { name } })}
      />
    </>
  )
  return inFolder ? (
    <WorkspaceRecordPage
      trail={trail}
      actions={openFolderActions}
      controls={null}
      read={shownRead}
      layout='fill'
    >
      {listPage}
    </WorkspaceRecordPage>
  ) : (
    <LiveWorkspacePage workspaceId={workspaceId} current='workflows' read={shownRead} table>
      {listPage}
    </LiveWorkspacePage>
  )
}
