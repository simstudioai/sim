'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Avatar,
  Chip,
  ChipConfirmModal,
  ChipDropdown,
  type ChipDropdownOption,
  Plus,
  toast,
  Upload,
  useCopyToClipboard,
} from '@sim/emcn'
import { FolderPlus, Pencil, Table as TableIcon, Trash } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { formatCount } from '@sim/utils/formatting'
import { useParams, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { PermissionAccessBoundary } from '@/components/access-requests/permission-access-boundary'
import { ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import type { SettingsAction } from '@/components/settings/settings-header'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { TableDefinition } from '@/lib/table'
import { generateUniqueTableName, MAX_TABLE_BATCH_ITEMS } from '@/lib/table/constants'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import type {
  MoveOptionNode,
  SortableResource,
} from '@/app/workspace/[workspaceId]/components/folders'
import {
  buildDescendantIndex,
  buildMoveOptions,
  buildMoveOptionsExcludingSubtrees,
  EMPTY_LOCATION_CELL,
  FOLDER_LOCATION_COLUMN,
  folderBreadcrumbItems,
  FolderContextMenu,
  FOLDERED_RESOURCE_HEADERS,
  folderedResourceListHref,
  folderLocationLabel,
  folderRow,
  folderRowId,
  FoldersLoadError,
  isSearchingResources,
  nextUntitledFolderName,
  parseFolderedRowId,
  parseMoveOptionValue,
  scopeFolderedItems,
  sortResources,
  splitFolderedRowIds,
  useFolderNavigation,
  useFolderRowDragDrop,
} from '@/app/workspace/[workspaceId]/components/folders'
import { reportBulkOutcome } from '@/app/workspace/[workspaceId]/components/resource/bulk-outcome'
import { ResourceActionBar } from '@/app/workspace/[workspaceId]/components/resource/components/action-bar'
import { ownerCell } from '@/app/workspace/[workspaceId]/components/resource/components/owner-cell'
import type {
  FilterTag,
  SearchConfig,
  SortConfig,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import {
  ResourceFilterPanel,
  ResourceFilterSection,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import type {
  ResourceColumn,
  ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  EMPTY_CELL_PLACEHOLDER,
  Resource,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { resourceListState } from '@/app/workspace/[workspaceId]/components/resource/resource-list-state'
import { selectionLabel } from '@/app/workspace/[workspaceId]/components/resource/selection-label'
import { useResourceRowSelection } from '@/app/workspace/[workspaceId]/components/resource/use-resource-row-selection'
import { useRegisterGlobalCommands } from '@/app/workspace/[workspaceId]/providers/global-commands-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  DeleteTableModal,
  ImportCsvDialog,
  ImportProgressMenu,
  TablesListContextMenu,
} from '@/app/workspace/[workspaceId]/tables/components'
import { TableContextMenu } from '@/app/workspace/[workspaceId]/tables/components/table-context-menu'
import { useWorkspaceTablesRoom } from '@/app/workspace/[workspaceId]/tables/hooks/use-workspace-tables-room'
import TablesLoading from '@/app/workspace/[workspaceId]/tables/loading'
import {
  tablesListPreferenceConfig,
  tablesParsers,
  tablesSortParams,
  tablesUrlKeys,
} from '@/app/workspace/[workspaceId]/tables/search-params'
import { useCreateFolder, useDeleteFolderMutation, useUpdateFolder } from '@/hooks/queries/folders'
import { usePinItem, usePinnedIds, useUnpinItem } from '@/hooks/queries/pinned-items'
import {
  exportTable,
  useBulkDeleteTables,
  useBulkMoveTables,
  useCreateTable,
  useDeleteTable,
  useImportCsv,
  useMoveTable,
  useRenameTable,
  useTablesList,
} from '@/hooks/queries/tables'
import { getCanonicalFolderPath } from '@/hooks/queries/utils/folder-tree'
import { useWorkspaceMembersQuery, type WorkspaceMember } from '@/hooks/queries/workspace'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useResourceListPreferences } from '@/hooks/use-resource-list-preferences'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'
import type { WorkflowFolder } from '@/stores/folders/types'
import { useInFlightUploadsStore } from '@/stores/in-flight-uploads/store'
import type { ResourceListPreference } from '@/stores/resource-list-preferences'
import { useImportTrayStore } from '@/stores/table/import-tray/store'

const logger = createLogger('Tables')

const COLUMNS: ResourceColumn[] = [
  { id: 'name', header: 'Name' },
  { id: 'columns', header: 'Columns', dropOrder: 3 },
  { id: 'rows', header: 'Rows', dropOrder: 5 },
  { id: 'created', header: 'Created', dropOrder: 1 },
  { id: 'owner', header: 'Owner', dropOrder: 2 },
  { id: 'updated', header: 'Last updated', dropOrder: 6 },
]

const SEARCH_COLUMNS: ResourceColumn[] = [...COLUMNS, FOLDER_LOCATION_COLUMN]

/** This list's private drag MIME, so a drag started on another list is never mistaken for one
 *  of these rows. */
const TABLE_ROW_DRAG_MIME = 'application/x-sim-workspace-table-rows'

/** Root label for breadcrumbs and the "move to workspace root" destination. */
const ROOT_LABEL = FOLDERED_RESOURCE_HEADERS.table.rootLabel

const EMPTY_TABLES: TableDefinition[] = []

/** A list row (and the right-clicked row), resolved to the entity it refers to. */
type TableResourceItem =
  { kind: 'table'; table: TableDefinition } | { kind: 'folder'; folder: WorkflowFolder }

export function Tables() {
  return (
    <PermissionAccessBoundary configKey='hideTablesTab'>
      <TablesContent />
    </PermissionAccessBoundary>
  )
}

function TablesContent() {
  const params = useParams()
  const router = useRouter()
  const workspaceId = params.workspaceId as string

  const { isCapabilityAllowed } = usePermissionConfig()
  const canCreateTable = isCapabilityAllowed('tables.create')
  const canExportTable = isCapabilityAllowed('tables.export')

  const userPermissions = useUserPermissionsContext()
  const canEdit = userPermissions.canEdit === true
  const { hasEditRole, editPausedReason } = userPermissions
  const { copy: copyToClipboard } = useCopyToClipboard()
  const copyId = (id: string) =>
    void copyToClipboard(id).then((copied) => {
      if (copied) toast.success('ID copied')
      else toast.error("Couldn't copy ID")
    })

  // Joined for the live tables list: a `workspace-tables-changed` broadcast (fanned out by the table
  // mutation service) invalidates the list so this view refetches without waiting for staleness.
  useWorkspaceTablesRoom(workspaceId)

  const tablesQuery = useTablesList(workspaceId)
  const { isLoading, isPlaceholderData, isFetching, error, refetch } = tablesQuery
  const tablesBlocked = isBlockingQueryError(tablesQuery)
  const tables = (tablesBlocked ? undefined : tablesQuery.data) ?? EMPTY_TABLES
  const { data: members, isError: membersFailed } = useWorkspaceMembersQuery(workspaceId)
  const pinnedTableIds = usePinnedIds(workspaceId, 'table')
  // Folder pins live in their own `resourceType` namespace, so a page listing
  // folders alongside tables resolves two sets.
  const pinnedFolderIds = usePinnedIds(workspaceId, 'folder')
  const pinItem = usePinItem()
  const unpinItem = useUnpinItem()

  const {
    currentFolderId,
    setCurrentFolderId,
    openFolder,
    ancestors: folderChain,
    folders,
    folderById,
    foldersResolved,
    foldersSettled,
    foldersRead,
  } = useFolderNavigation({
    resourceType: 'table',
    workspaceId,
    /** Declared below; only ever called from a click, long after this render initializes it. */
    onBeforeOpenFolder: () => setSearchTerm(''),
  })

  /**
   * Logged from an effect, not the render body: a render-phase log fires again on every
   * re-render while the error persists, and on each of React's double renders in dev.
   */
  useEffect(() => {
    if (error) logger.error('Failed to load tables:', error)
  }, [error])

  const deleteTable = useDeleteTable(workspaceId)
  const renameTable = useRenameTable(workspaceId)
  const createTable = useCreateTable(workspaceId)
  const moveTable = useMoveTable(workspaceId)
  const bulkMoveTables = useBulkMoveTables(workspaceId)
  const bulkDeleteTables = useBulkDeleteTables(workspaceId)
  const importCsv = useImportCsv()
  const createFolder = useCreateFolder()
  const updateFolder = useUpdateFolder()
  const deleteFolder = useDeleteFolderMutation()

  const membersById = useMemo(() => {
    const map = new Map<string, WorkspaceMember>()
    for (const member of members ?? []) map.set(member.userId, member)
    return map
  }, [members])

  /**
   * One rename session multiplexed over both row kinds — the shared `Resource`
   * table has a single editing cell, so the id it carries has to resolve to
   * either a folder or a table. Both mutations toast their own failure; the hook
   * restores the original name and keeps the field open.
   */
  const listRename = useInlineRename({
    onSave: (rowId, name) => {
      const parsed = parseFolderedRowId(rowId)
      if (parsed.kind === 'folder') {
        return updateFolder
          .mutateAsync({
            workspaceId,
            resourceType: 'table',
            id: parsed.id,
            updates: { name },
          })
          .catch((err: unknown) => {
            toast.error("Couldn't rename folder", {
              description: getUserFacingErrorMessage(err, ''),
              duration: 5000,
            })
            throw err
          })
      }
      return renameTable.mutateAsync({ tableId: parsed.id, name })
    },
  })

  const breadcrumbRename = useInlineRename({
    onSave: (folderId, name) =>
      updateFolder
        .mutateAsync({ workspaceId, resourceType: 'table', id: folderId, updates: { name } })
        .catch((err: unknown) => {
          toast.error("Couldn't rename folder", {
            description: getUserFacingErrorMessage(err, ''),
            duration: 5000,
          })
          throw err
        }),
  })

  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [isDeleteFolderDialogOpen, setIsDeleteFolderDialogOpen] = useState(false)
  const [isBulkDeleteDialogOpen, setIsBulkDeleteDialogOpen] = useState(false)
  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false)
  const [activeTable, setActiveTable] = useState<TableDefinition | null>(null)
  const [activeFolder, setActiveFolder] = useState<WorkflowFolder | null>(null)

  const [{ search: urlSearchTerm, rows: rowCountFilter, owner: ownerFilter }, setTableFilters] =
    useQueryStates(tablesParsers, tablesUrlKeys)

  const {
    sort: sortColumn,
    dir: sortDirection,
    activeSort,
    onSort: applyUrlSort,
  } = useUrlSort(tablesSortParams, tablesUrlKeys)

  const currentListPreference = useMemo<ResourceListPreference>(
    () => ({
      sort: { column: sortColumn, direction: sortDirection },
      filters: { rows: rowCountFilter, owner: ownerFilter },
    }),
    [sortColumn, sortDirection, rowCountFilter, ownerFilter]
  )

  const applyListPreference = useCallback(
    (preference: ResourceListPreference) => {
      void setTableFilters({
        rows: [...preference.filters.rows],
        owner: [...preference.filters.owner],
      })
      applyUrlSort(preference.sort.column, preference.sort.direction)
    },
    [applyUrlSort, setTableFilters]
  )

  const {
    isReady: isListPreferenceReady,
    setFilter: setListFilter,
    clearFilters: clearTableFilters,
    setSort: setListSort,
    clearSort: clearListSort,
  } = useResourceListPreferences({
    workspaceId,
    config: tablesListPreferenceConfig,
    preference: currentListPreference,
    applyPreference: applyListPreference,
  })

  /**
   * The input is controlled directly by the instant nuqs value; only the URL
   * write is debounced. The in-memory filter below still reads a debounced value
   * so it doesn't recompute on every keystroke.
   */
  const setSearchTerm = useDebouncedSearchSetter((value, options) =>
    setTableFilters({ search: value }, options)
  )
  const debouncedSearchTerm = useSearchFilterValue(urlSearchTerm, SEARCH_DEBOUNCE_MS)

  const setRowCountFilter = useCallback(
    (next: string[]) => setListFilter('rows', next),
    [setListFilter]
  )
  const setOwnerFilter = useCallback(
    (next: string[]) => setListFilter('owner', next),
    [setListFilter]
  )

  const [uploadProgress, setUploadProgress] = useState({ completed: 0, total: 0 })
  const uploading = uploadProgress.total > 0
  const csvInputRef = useRef<HTMLInputElement>(null)

  /**
   * Indexed once. These resolve a dragged row's current placement and run per dragged row inside
   * `dragover`, which fires continuously — a linear scan there is O(selection x resources) per
   * event, and the worst case (hesitating over the folder the selection already lives in) does
   * not short-circuit.
   */
  const tableById = useMemo(() => {
    const byId = new Map<string, TableDefinition>()
    for (const table of tables) byId.set(table.id, table)
    return byId
  }, [tables])
  const tableByIdRef = useRef(tableById)
  tableByIdRef.current = tableById

  const tablesRef = useRef(tables)
  tablesRef.current = tables

  const {
    isOpen: isListContextMenuOpen,
    position: listContextMenuPosition,
    handleContextMenu: handleListContextMenu,
    closeMenu: closeListContextMenu,
  } = useContextMenu()

  const {
    isOpen: isRowContextMenuOpen,
    position: rowContextMenuPosition,
    handleContextMenu: handleRowCtxMenu,
    closeMenu: closeRowContextMenu,
  } = useContextMenu()

  /** Which row kind the row context menu acts on — whichever active slot the handler filled. */
  const contextMenuKind: 'table' | 'folder' = activeFolder ? 'folder' : 'table'

  /**
   * Descendants of every folder, so a move destination that sits inside the moved folder can
   * be excluded — reparenting a folder under its own child would close a cycle (the server
   * rejects it; this keeps it out of the menu, and out of a valid drop target, entirely).
   */
  const descendantFolderIds = useMemo(() => buildDescendantIndex(folders), [folders])

  /** A query stops scoping the list to the open folder — see {@link scopeFolderedItems}. */
  const isSearching = isSearchingResources(debouncedSearchTerm)

  const visibleFolders = useMemo(
    () =>
      scopeFolderedItems(folders, {
        currentFolderId,
        search: debouncedSearchTerm,
        getParentId: (folder) => folder.parentId ?? null,
        getSearchText: (folder) => [folder.name],
      }),
    [folders, currentFolderId, debouncedSearchTerm]
  )

  const processedTables = useMemo(() => {
    let result = scopeFolderedItems(tables, {
      currentFolderId,
      search: debouncedSearchTerm,
      /**
       * A `folderId` that no longer names an active folder — restored on its own out
       * of Recently Deleted while its folder stayed archived — would otherwise match
       * no level at all and leave the table unreachable from every view. Fall it back
       * to the root instead — but only once `foldersResolved` says the index is the complete
       * set for THIS workspace. Gating on a loading flag instead would treat an errored fetch,
       * a disabled query, or the previous workspace's cached folders as "no such folder" and
       * drag every foldered table to the root.
       */
      getParentId: (t) => {
        const folderId = t.folderId ?? null
        return !foldersResolved || !folderId || folderById.has(folderId) ? folderId : null
      },
      getSearchText: (t) => [t.name],
    })

    if (rowCountFilter.length > 0) {
      result = result.filter((t) => {
        if (rowCountFilter.includes('empty') && t.rowCount === 0) return true
        if (rowCountFilter.includes('small') && t.rowCount >= 1 && t.rowCount <= 100) return true
        if (rowCountFilter.includes('large') && t.rowCount > 100) return true
        return false
      })
    }
    if (ownerFilter.length > 0) {
      result = result.filter((t) => ownerFilter.includes(t.createdBy))
    }
    return result
  }, [
    tables,
    currentFolderId,
    folderById,
    foldersResolved,
    debouncedSearchTerm,
    rowCountFilter,
    ownerFilter,
  ])

  /**
   * Folders and tables sort as ONE list — a folder never outranks a table it ties with, so a
   * pinned table reaches the top of the list rather than the top of the table section.
   *
   * Decorate-sort: each row's key + pinned flag is computed ONCE (O(N)) so the comparator
   * never re-runs Date parsing or member lookups per comparison. Folders carry no column or
   * row count, so those keys are `null` and land the folders last in both directions —
   * matching the em-dash they show in those cells.
   */
  const sortedEntries = useMemo(() => {
    const entries: SortableResource<TableResourceItem>[] = []

    for (const folder of visibleFolders) {
      entries.push({
        item: { kind: 'folder', folder },
        pinned: pinnedFolderIds.has(folder.id),
        name: folder.name,
        key:
          sortColumn === 'columns' || sortColumn === 'rows'
            ? null
            : sortColumn === 'created'
              ? new Date(folder.createdAt).getTime()
              : sortColumn === 'updated'
                ? new Date(folder.updatedAt).getTime()
                : sortColumn === 'owner'
                  ? (membersById.get(folder.userId)?.name ?? null)
                  : folder.name,
      })
    }

    for (const table of processedTables) {
      entries.push({
        item: { kind: 'table', table },
        pinned: pinnedTableIds.has(table.id),
        name: table.name,
        key:
          sortColumn === 'columns'
            ? table.schema.columns.length
            : sortColumn === 'rows'
              ? table.rowCount
              : sortColumn === 'created'
                ? new Date(table.createdAt).getTime()
                : sortColumn === 'updated'
                  ? new Date(table.updatedAt).getTime()
                  : sortColumn === 'owner'
                    ? (membersById.get(table.createdBy)?.name ?? null)
                    : table.name,
      })
    }

    return sortResources(entries, sortDirection)
  }, [
    visibleFolders,
    processedTables,
    sortColumn,
    sortDirection,
    membersById,
    pinnedFolderIds,
    pinnedTableIds,
  ])

  const baseRows: ResourceRow[] = useMemo(
    () =>
      sortedEntries.map(({ item, pinned }): ResourceRow => {
        if (item.kind === 'folder') {
          return folderRow(item.folder, {
            pinned,
            cells: {
              columns: { label: EMPTY_CELL_PLACEHOLDER },
              rows: { label: EMPTY_CELL_PLACEHOLDER },
              created: timeCell(item.folder.createdAt),
              owner: ownerCell(item.folder.userId, membersById),
              updated: timeCell(item.folder.updatedAt),
              /** A folder's location is its parent's path, not its own. */
              location: isSearching
                ? { label: folderLocationLabel(item.folder.parentId, folderById, ROOT_LABEL) }
                : EMPTY_LOCATION_CELL,
            },
          })
        }

        const { table } = item
        return {
          id: table.id,
          cells: {
            name: {
              icon: <TableIcon className='size-3.5' />,
              label: table.name,
              pinned,
            },
            columns: { label: String(table.schema.columns.length) },
            rows: { label: formatCount(table.rowCount) },
            created: timeCell(table.createdAt),
            owner: ownerCell(table.createdBy, membersById),
            updated: timeCell(table.updatedAt),
            location: isSearching
              ? { label: folderLocationLabel(table.folderId, folderById, ROOT_LABEL) }
              : EMPTY_LOCATION_CELL,
          },
        }
      }),
    [sortedEntries, membersById, folderById, isSearching]
  )

  /**
   * Layered on top of {@link baseRows} rather than folded into it so a keystroke
   * in the rename field rebuilds one cell instead of every row's cells.
   */
  const rows: ResourceRow[] = useMemo(() => {
    if (!listRename.editingId) return baseRows
    return baseRows.map((row) => {
      if (row.id !== listRename.editingId) return row
      return {
        ...row,
        cells: {
          ...row.cells,
          name: {
            ...row.cells.name,
            editing: {
              value: listRename.editValue,
              onChange: listRename.setEditValue,
              onSubmit: listRename.submitRename,
              onCancel: listRename.cancelRename,
              disabled: listRename.isSaving,
            },
          },
        },
      }
    })
  }, [
    baseRows,
    listRename.editingId,
    listRename.editValue,
    listRename.isSaving,
    listRename.setEditValue,
    listRename.submitRename,
    listRename.cancelRename,
  ])

  const startFolderRename = useCallback(
    (folder: WorkflowFolder) => listRename.startRename(folderRowId(folder.id), folder.name),
    [listRename.startRename]
  )

  /**
   * A dialog owns the keyboard while it is open. Without this, Escape closes the dialog AND
   * clears the selection behind it, so a bulk-delete confirm submits against a selection the
   * user just emptied; Delete and Cmd/Ctrl+A leak through the same way.
   */
  const isAnyDialogOpen = () =>
    isDeleteDialogOpen || isDeleteFolderDialogOpen || isBulkDeleteDialogOpen || isImportDialogOpen

  const visibleRowIds = useMemo(() => rows.map((row) => row.id), [rows])

  const {
    selectedRowIds,
    selectable: selectableConfig,
    replaceSelection,
    clearSelection,
  } = useResourceRowSelection({
    visibleRowIds,
    isKeyboardBlocked: () => !canEdit || listRename.editingId !== null || isAnyDialogOpen(),
    onDeleteSelected: () => handleBulkDelete(),
  })

  const { folderIds: selectedFolderIds, resourceIds: selectedTableIds } = useMemo(
    () => splitFolderedRowIds(selectedRowIds),
    [selectedRowIds]
  )

  const bulkDeleteLabel = useMemo(() => {
    const count = selectedTableIds.length + selectedFolderIds.length
    const firstName =
      selectedTableIds.length > 0
        ? tables.find((table) => table.id === selectedTableIds[0])?.name
        : folderById.get(selectedFolderIds[0])?.name
    return selectionLabel(count, firstName)
  }, [selectedTableIds, selectedFolderIds, tables, folderById])

  const openFolderActions: SettingsAction[] | undefined = useMemo(() => {
    if (!currentFolderId || !hasEditRole) return undefined
    const folder = folderById.get(currentFolderId)
    if (!folder) return undefined
    const paused = { disabled: Boolean(editPausedReason), disabledReason: editPausedReason }
    return [
      {
        label: 'Rename',
        icon: Pencil,
        onSelect: () => breadcrumbRename.startRename(folder.id, folder.name),
        ...paused,
      },
      {
        id: 'delete',
        label: 'Delete',
        icon: Trash,
        variant: 'destructive',
        /**
         * The only way to delete the folder you are inside — its own row is not in the list.
         * This is what makes the step-out in `handleDeleteFolder` reachable.
         */
        onSelect: () => {
          setActiveFolder(folder)
          setIsDeleteFolderDialogOpen(true)
        },
        ...paused,
      },
    ]
  }, [currentFolderId, folderById, hasEditRole, editPausedReason, breadcrumbRename.startRename])

  const currentFolderEditing = useMemo(() => {
    if (!currentFolderId || breadcrumbRename.editingId !== currentFolderId) return undefined
    return {
      isEditing: true,
      value: breadcrumbRename.editValue,
      onChange: breadcrumbRename.setEditValue,
      onSubmit: breadcrumbRename.submitRename,
      onCancel: breadcrumbRename.cancelRename,
      disabled: breadcrumbRename.isSaving,
    }
  }, [
    currentFolderId,
    breadcrumbRename.editingId,
    breadcrumbRename.editValue,
    breadcrumbRename.isSaving,
    breadcrumbRename.setEditValue,
    breadcrumbRename.submitRename,
    breadcrumbRename.cancelRename,
  ])

  const breadcrumbs = useMemo(
    () =>
      folderBreadcrumbItems({
        breadcrumbs: folderChain,
        rootLabel: ROOT_LABEL,
        rootIcon: FOLDERED_RESOURCE_HEADERS.table.rootIcon,
        onNavigate: openFolder,
        pending: currentFolderId != null && !foldersSettled,
        currentFolderEditing,
      }),
    [folderChain, currentFolderId, foldersSettled, openFolder, currentFolderEditing]
  )

  const searchConfig: SearchConfig = useMemo(
    () => ({
      value: urlSearchTerm,
      onChange: setSearchTerm,
      onClearAll: () => setSearchTerm(''),
      placeholder: 'Search tables…',
    }),
    [urlSearchTerm, setSearchTerm]
  )

  const sortConfig: SortConfig = useMemo(
    () => ({
      options: [
        { id: 'name', label: 'Name' },
        { id: 'columns', label: 'Columns' },
        { id: 'rows', label: 'Rows' },
        { id: 'created', label: 'Created' },
        { id: 'owner', label: 'Owner' },
        { id: 'updated', label: 'Last updated' },
      ],
      active: activeSort,
      onSort: setListSort,
      onClear: clearListSort,
    }),
    [activeSort, setListSort, clearListSort]
  )

  const rowCountDisplayLabel = useMemo(() => {
    if (rowCountFilter.length === 0) return 'All'
    if (rowCountFilter.length === 1) {
      const labels: Record<string, string> = {
        empty: 'Empty',
        small: 'Small (1–100)',
        large: 'Large (101+)',
      }
      return labels[rowCountFilter[0]] ?? rowCountFilter[0]
    }
    return `${rowCountFilter.length} selected`
  }, [rowCountFilter])

  const ownerDisplayLabel = useMemo(() => {
    if (ownerFilter.length === 0) return 'All'
    if (ownerFilter.length === 1) return membersById.get(ownerFilter[0])?.name ?? '1 member'
    return `${ownerFilter.length} members`
  }, [ownerFilter, membersById])

  const memberOptions: ChipDropdownOption[] = useMemo(
    () =>
      (members ?? []).map((m) => ({
        value: m.userId,
        label: m.name,
        iconElement: <Avatar size='xs' name={m.name} src={m.image} aria-hidden />,
      })),
    [members]
  )

  const hasActiveFilters = rowCountFilter.length > 0 || ownerFilter.length > 0

  const filterContent = useMemo(
    () => (
      <ResourceFilterPanel>
        <ResourceFilterSection label='Row count'>
          <ChipDropdown
            aria-label='Row count'
            options={[
              { value: 'empty', label: 'Empty' },
              { value: 'small', label: 'Small (1–100 rows)' },
              { value: 'large', label: 'Large (101+ rows)' },
            ]}
            multiple
            value={rowCountFilter}
            onChange={setRowCountFilter}
            displayLabel={rowCountDisplayLabel}
            allLabel='All'
            align='start'
            fullWidth
          />
        </ResourceFilterSection>
        {(memberOptions.length > 0 || membersFailed) && (
          <ResourceFilterSection
            label='Owner'
            unavailableReason={membersFailed ? "Couldn't load members" : undefined}
          >
            <ChipDropdown
              aria-label='Owner'
              disabled={membersFailed}
              options={memberOptions}
              multiple
              value={ownerFilter}
              onChange={setOwnerFilter}
              displayLabel={ownerDisplayLabel}
              searchable
              searchPlaceholder='Search members…'
              align='start'
              fullWidth
            />
          </ResourceFilterSection>
        )}
        {hasActiveFilters && (
          <Chip fullWidth className='justify-center' onClick={clearTableFilters}>
            Clear filters
          </Chip>
        )}
      </ResourceFilterPanel>
    ),
    [
      rowCountFilter,
      ownerFilter,
      memberOptions,
      rowCountDisplayLabel,
      ownerDisplayLabel,
      hasActiveFilters,
      setRowCountFilter,
      setOwnerFilter,
      clearTableFilters,
    ]
  )

  const filterTags: FilterTag[] = useMemo(() => {
    const tags: FilterTag[] = []
    if (rowCountFilter.length > 0) {
      const rowLabels: Record<string, string> = { empty: 'Empty', small: 'Small', large: 'Large' }
      const label =
        rowCountFilter.length === 1
          ? `Row count: ${rowLabels[rowCountFilter[0]]}`
          : `Row count: ${rowCountFilter.length} selected`
      tags.push({ label, onRemove: () => setRowCountFilter([]) })
    }
    if (ownerFilter.length > 0) {
      const label =
        ownerFilter.length === 1
          ? `Owner: ${membersById.get(ownerFilter[0])?.name ?? '1 member'}`
          : `Owner: ${ownerFilter.length} members`
      tags.push({ label, onRemove: () => setOwnerFilter([]) })
    }
    return tags
  }, [rowCountFilter, ownerFilter, membersById, setRowCountFilter, setOwnerFilter])

  const listState = resourceListState({
    rowCount: rows.length,
    isLoading,
    isPlaceholderData,
    error,
    search: debouncedSearchTerm,
    filterCount: filterTags.length,
    foldersResolved,
  })

  const clearSearchAndFilters = () => {
    setSearchTerm('')
    clearTableFilters()
  }

  const handleContentContextMenu = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement
      if (
        !hasEditRole ||
        target.closest('[data-resource-row]') ||
        target.closest('button, input, a, [role="button"]')
      ) {
        return
      }
      handleListContextMenu(e)
    },
    [hasEditRole, handleListContextMenu]
  )

  const handleRowClick = useCallback(
    (rowId: string) => {
      if (isRowContextMenuOpen || listRename.editingId === rowId) return
      const parsed = parseFolderedRowId(rowId)
      if (parsed.kind === 'folder') {
        openFolder(parsed.id)
        return
      }
      router.push(`/workspace/${workspaceId}/tables/${parsed.id}`)
    },
    [isRowContextMenuOpen, listRename.editingId, router, workspaceId, openFolder]
  )

  const resolveRowItem = useCallback(
    (rowId: string): TableResourceItem | null => {
      const parsed = parseFolderedRowId(rowId)
      if (parsed.kind === 'folder') {
        const folder = folderById.get(parsed.id)
        return folder ? { kind: 'folder', folder } : null
      }
      const table = tables.find((t) => t.id === parsed.id)
      return table ? { kind: 'table', table } : null
    },
    [folderById, tables]
  )

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, rowId: string) => {
      const item = resolveRowItem(rowId)
      if (!item) return
      /**
       * Right-clicking outside the selection retargets it, so the menu always acts on what is
       * highlighted. Right-clicking inside it leaves the selection alone and the menu switches
       * its move/delete entries to the bulk handlers.
       */
      if (hasEditRole && !selectedRowIds.has(rowId)) replaceSelection([rowId])
      if (item.kind === 'folder') {
        setActiveFolder(item.folder)
        setActiveTable(null)
      } else {
        setActiveTable(item.table)
        setActiveFolder(null)
      }
      handleRowCtxMenu(e)
    },
    [resolveRowItem, handleRowCtxMenu, hasEditRole, selectedRowIds, replaceSelection]
  )

  /** Move targets for a table: every folder, since a table has no subtree. */
  const tableMoveOptions: MoveOptionNode[] = useMemo(
    () => buildMoveOptions({ folders, rootLabel: ROOT_LABEL }),
    [folders]
  )

  const folderMoveOptions: MoveOptionNode[] = useMemo(
    () =>
      activeFolder
        ? buildMoveOptionsExcludingSubtrees({
            folders,
            rootLabel: ROOT_LABEL,
            excludeFolderIds: [activeFolder.id],
            descendantsByFolderId: descendantFolderIds,
          })
        : [],
    [activeFolder, folders, descendantFolderIds]
  )

  /**
   * Destinations for the action bar's move menu. Every selected folder — and everything beneath
   * it — is excluded, since a folder cannot be filed into itself or its own subtree.
   */
  const bulkMoveOptions: MoveOptionNode[] = useMemo(
    () =>
      buildMoveOptionsExcludingSubtrees({
        folders,
        rootLabel: ROOT_LABEL,
        excludeFolderIds: selectedFolderIds,
        descendantsByFolderId: descendantFolderIds,
      }),
    [selectedFolderIds, folders, descendantFolderIds]
  )

  const handleMoveTable = useCallback(
    (optionValue: string) => {
      if (!activeTable) return
      const folderId = parseMoveOptionValue(optionValue)
      /**
       * Placement is re-read from the live list rather than trusted from `activeTable`, which
       * is a snapshot taken when the menu opened. A refetch or a concurrent move since then
       * would make the no-op check compare against a stale location and skip a write the user
       * asked for.
       */
      const current = tablesRef.current.find((table) => table.id === activeTable.id) ?? activeTable
      if ((current.folderId ?? null) === folderId) {
        closeRowContextMenu()
        return
      }
      moveTable.mutate({ tableId: activeTable.id, folderId })
      closeRowContextMenu()
    },
    // mutation objects are unstable; mutate is stable in v5
    [activeTable, closeRowContextMenu]
  )

  /** Shared by the "Move to" submenu and by dropping a folder row onto another folder. */
  const moveFolderTo = useCallback(
    (folderId: string, parentId: string | null) => {
      updateFolder.mutate(
        { workspaceId, resourceType: 'table', id: folderId, updates: { parentId } },
        {
          onError: (err) =>
            toast.error("Couldn't move folder", {
              description: getUserFacingErrorMessage(err, ''),
              duration: 5000,
            }),
        }
      )
    },
    // mutation objects are unstable; mutate is stable in v5
    [workspaceId]
  )

  const handleMoveFolder = useCallback(
    (optionValue: string) => {
      if (!activeFolder) return
      const parentId = parseMoveOptionValue(optionValue)
      // Same reasoning as `handleMoveTable`: compare against the live row, not the snapshot.
      const current = folderById.get(activeFolder.id) ?? activeFolder
      if ((current.parentId ?? null) !== parentId) moveFolderTo(activeFolder.id, parentId)
      closeRowContextMenu()
    },
    [activeFolder, folderById, moveFolderTo, closeRowContextMenu]
  )

  /**
   * The one move path for every multi-row gesture — dropping a selection onto a folder row and
   * the action bar's "Move to" menu both land here, so a mixed selection of tables and folders
   * commits as a single operation instead of one request per row.
   */
  const moveRowsTo = useCallback(
    (rows: { tableIds: string[]; folderIds: string[] }, targetFolderId: string | null) => {
      if (rows.tableIds.length === 0 && rows.folderIds.length === 0) return
      if (rows.tableIds.length + rows.folderIds.length > MAX_TABLE_BATCH_ITEMS) {
        toast.error("Couldn't move items", {
          description: `Select ${MAX_TABLE_BATCH_ITEMS} or fewer at once`,
        })
        return
      }
      bulkMoveTables.mutate(
        { ...rows, targetFolderId },
        {
          onSuccess: (result) => {
            clearSelection()
            reportBulkOutcome(result, 'move')
          },
        }
      )
    },
    // mutation objects are unstable; mutate is stable in v5
    [clearSelection]
  )

  const handleBulkMove = useCallback(
    (optionValue: string) => {
      moveRowsTo(
        { tableIds: selectedTableIds, folderIds: selectedFolderIds },
        parseMoveOptionValue(optionValue)
      )
    },
    [moveRowsTo, selectedTableIds, selectedFolderIds]
  )

  /**
   * Enforced here rather than only on the action bar: the row context menu and the Delete key
   * reach the same operation, and the server rejects an over-cap request outright — so without
   * this the user confirms a delete that cannot succeed.
   */
  const exceedsBatchCap = selectedTableIds.length + selectedFolderIds.length > MAX_TABLE_BATCH_ITEMS

  const handleBulkDelete = useCallback(() => {
    if (selectedTableIds.length === 0 && selectedFolderIds.length === 0) return
    if (exceedsBatchCap) {
      toast.error("Couldn't delete items", {
        description: `Select ${MAX_TABLE_BATCH_ITEMS} or fewer at once`,
      })
      return
    }
    setIsBulkDeleteDialogOpen(true)
  }, [selectedTableIds, selectedFolderIds, exceedsBatchCap])

  const confirmBulkDelete = useCallback(async () => {
    const result = await bulkDeleteTables.mutateAsync({
      tableIds: selectedTableIds,
      folderIds: selectedFolderIds,
    })
    clearSelection()
    reportBulkOutcome(result, 'delete')
    // mutation objects are unstable; mutateAsync is stable in v5
  }, [selectedTableIds, selectedFolderIds, clearSelection])

  /**
   * A context menu opened on a multi-row selection acts on the whole selection. Resolved inside
   * these handlers rather than at each menu prop, so the menus stay unaware selection exists.
   */
  const hasMultiSelection = selectedRowIds.size > 1
  const hasMultiSelectionRef = useRef(hasMultiSelection)
  hasMultiSelectionRef.current = hasMultiSelection

  const activeMoveOptions = hasMultiSelection ? bulkMoveOptions : tableMoveOptions
  const activeFolderMoveOptions = hasMultiSelection ? bulkMoveOptions : folderMoveOptions

  const handleMoveTableFromMenu = useCallback(
    (optionValue: string) => {
      if (hasMultiSelectionRef.current) return handleBulkMove(optionValue)
      return handleMoveTable(optionValue)
    },
    [handleBulkMove, handleMoveTable]
  )

  const handleMoveFolderFromMenu = useCallback(
    (optionValue: string) => {
      if (hasMultiSelectionRef.current) return handleBulkMove(optionValue)
      return handleMoveFolder(optionValue)
    },
    [handleBulkMove, handleMoveFolder]
  )

  const handleDeleteTableFromMenu = useCallback(() => {
    if (hasMultiSelectionRef.current) {
      handleBulkDelete()
      return
    }
    setIsDeleteDialogOpen(true)
  }, [handleBulkDelete])

  const handleDeleteFolderFromMenu = useCallback(() => {
    if (hasMultiSelectionRef.current) {
      handleBulkDelete()
      return
    }
    setIsDeleteFolderDialogOpen(true)
  }, [handleBulkDelete])

  const rowDragDropConfig = useFolderRowDragDrop({
    dragMime: TABLE_ROW_DRAG_MIME,
    canEdit,
    editingRowId: listRename.editingId,
    descendantsByFolderId: descendantFolderIds,
    getFolderParentId: (folderId) => folderById.get(folderId)?.parentId ?? null,
    getResourceFolderId: (tableId) => tableByIdRef.current.get(tableId)?.folderId ?? null,
    getRowLabel: (rowId) => {
      const parsed = parseFolderedRowId(rowId)
      return parsed.kind === 'folder'
        ? (folderById.get(parsed.id)?.name ?? 'Folder')
        : (tableByIdRef.current.get(parsed.id)?.name ?? 'Table')
    },
    onMoveRows: ({ folderIds, resourceIds }, targetFolderId) =>
      moveRowsTo({ folderIds, tableIds: resourceIds }, targetFolderId),
    selection: { selectedRowIds, visibleRowIds, replaceSelection },
    onSpringOpenFolder: setCurrentFolderId,
    currentFolderId,
    bodyDropFolderId: isSearching ? undefined : currentFolderId,
  })

  const handleDelete = async () => {
    if (!activeTable) return
    try {
      await deleteTable.mutateAsync(activeTable.id)
      setIsDeleteDialogOpen(false)
      setActiveTable(null)
    } catch (err) {
      logger.error('Failed to delete table:', err)
    }
  }

  const handleTogglePin = useCallback(() => {
    const target =
      contextMenuKind === 'folder'
        ? activeFolder && { resourceType: 'folder' as const, id: activeFolder.id }
        : activeTable && { resourceType: 'table' as const, id: activeTable.id }
    if (!target) return
    const pinned =
      target.resourceType === 'folder'
        ? pinnedFolderIds.has(target.id)
        : pinnedTableIds.has(target.id)
    const mutation = pinned ? unpinItem : pinItem
    mutation.mutate({ workspaceId, resourceType: target.resourceType, resourceId: target.id })
    closeRowContextMenu()
    // mutation objects are unstable; mutate is stable in v5
  }, [
    workspaceId,
    contextMenuKind,
    activeFolder,
    activeTable,
    pinnedFolderIds,
    pinnedTableIds,
    closeRowContextMenu,
  ])

  const handleDeleteFolder = async () => {
    if (!activeFolder) return
    await deleteFolder.mutateAsync({
      workspaceId,
      resourceType: 'table',
      id: activeFolder.id,
    })
    // The open folder just disappeared — fall back to its parent rather than
    // leaving a `?folderId=` pointing at an archived folder. Not `openFolder`:
    // this is a forced correction, so it must neither clear an active search nor
    // push a back-stack entry aimed at the folder that was just deleted.
    if (currentFolderId === activeFolder.id) {
      setCurrentFolderId(activeFolder.parentId, { history: 'replace' })
    }
  }

  const handleCsvChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files
    if (!list || list.length === 0 || !workspaceId) return

    const csvFiles = Array.from(list).filter((f) => {
      const ext = f.name.split('.').pop()?.toLowerCase()
      return ext === 'csv' || ext === 'tsv'
    })

    if (csvFiles.length === 0) {
      toast.error("Couldn't import files", { description: 'Select CSV or TSV files' })
      if (csvInputRef.current) csvInputRef.current.value = ''
      return
    }

    const releaseUpload = useInFlightUploadsStore.getState().begin()
    try {
      setUploadProgress({ completed: 0, total: csvFiles.length })
      for (let index = 0; index < csvFiles.length; index++) {
        const file = csvFiles[index]
        let importId: string | null = null
        toast.success(`Importing "${file.name}" in the background`)
        try {
          await importCsv.mutateAsync({
            workspaceId,
            folderPath: getCanonicalFolderPath(currentFolderId, folderById),
            file,
            onCreated: (createdImportId) => {
              importId = createdImportId
              useImportTrayStore.getState().startUpload({
                uploadId: createdImportId,
                workspaceId,
                title: file.name,
              })
            },
            onProgress: (percent) => {
              if (importId) useImportTrayStore.getState().setUploadPercent(importId, percent)
            },
          })
          if (importId) {
            useImportTrayStore.getState().endUpload(importId)
            useImportTrayStore.getState().consumeCanceled(importId)
          }
        } catch {
          if (importId) useImportTrayStore.getState().endUpload(importId)
        } finally {
          setUploadProgress({ completed: index + 1, total: csvFiles.length })
        }
      }
    } catch (err) {
      logger.error('Error uploading CSV:', err)
      toast.error("Couldn't import CSV")
    } finally {
      releaseUpload()
      setUploadProgress({ completed: 0, total: 0 })
      if (csvInputRef.current) {
        csvInputRef.current.value = ''
      }
    }
  }

  const handleListUploadCsv = useCallback(() => {
    csvInputRef.current?.click()
    closeListContextMenu()
  }, [closeListContextMenu])

  const uploadButtonLabel = uploading
    ? `${uploadProgress.completed}/${uploadProgress.total}`
    : 'Import CSV'

  // `mutateAsync` is stable in TanStack Query v5 — extract it so the callback
  // can list it as a dep instead of the unstable mutation object.
  const createTableAsync = createTable.mutateAsync
  const handleCreateTable = useCallback(async () => {
    const existingNames = tables.map((t) => t.name)
    const name = generateUniqueTableName(existingNames)
    try {
      const result = await createTableAsync({
        name,
        folderId: currentFolderId,
        schema: {
          columns: [{ name: 'name', type: 'string' }],
        },
        initialRowCount: 1,
      })
      const tableId = result?.data?.table?.id
      if (tableId) {
        router.push(`/workspace/${workspaceId}/tables/${tableId}`)
      }
    } catch (err) {
      logger.error('Failed to create table:', err)
    }
  }, [tables, router, workspaceId, currentFolderId, createTableAsync])

  const createFolderAsync = createFolder.mutateAsync
  const handleCreateFolder = useCallback(async () => {
    try {
      const folder = await createFolderAsync({
        workspaceId,
        resourceType: 'table',
        name: nextUntitledFolderName(folders, currentFolderId),
        parentId: currentFolderId ?? undefined,
      })
      /**
       * A live search term filters the folder list too, so a brand-new "New folder" would not
       * match it — the row never renders, the rename field never appears, and the create reads
       * as a no-op even though it succeeded. Clear the search so the thing just created is on
       * screen to be named.
       */
      setSearchTerm('')
      startFolderRename(folder)
    } catch (err) {
      logger.error('Failed to create folder:', err)
      toast.error("Couldn't create folder", {
        description: getUserFacingErrorMessage(err, ''),
        duration: 5000,
      })
    }
  }, [workspaceId, folders, currentFolderId, createFolderAsync, setSearchTerm, startFolderRename])

  useRegisterGlobalCommands(() => [
    { id: 'tables-new-table', handler: () => void handleCreateTable() },
    { id: 'tables-new-folder', handler: () => void handleCreateFolder() },
    {
      id: 'tables-import-csv',
      handler: () => {
        if (!uploading) csvInputRef.current?.click()
      },
    },
  ])

  const headerActions: SettingsAction[] = useMemo(
    () => [
      ...(hasEditRole && canCreateTable && !tablesBlocked
        ? [
            {
              label: uploadButtonLabel,
              icon: Upload,
              onSelect: () => csvInputRef.current?.click(),
              disabled: Boolean(editPausedReason) || uploading,
              disabledReason: editPausedReason,
            },
          ]
        : []),
      ...(hasEditRole
        ? [
            {
              label: 'New folder',
              icon: FolderPlus,
              onSelect: handleCreateFolder,
              disabled: Boolean(editPausedReason) || createFolder.isPending,
              disabledReason: editPausedReason,
            },
          ]
        : []),
      ...(hasEditRole && canCreateTable && !tablesBlocked
        ? [
            {
              label: 'New table',
              icon: Plus,
              onSelect: handleCreateTable,
              disabled: Boolean(editPausedReason) || uploading || createTable.isPending,
              disabledReason: editPausedReason,
            },
          ]
        : []),
    ],
    [
      canCreateTable,
      tablesBlocked,
      uploadButtonLabel,
      uploading,
      hasEditRole,
      editPausedReason,
      handleCreateFolder,
      handleCreateTable,
      createFolder.isPending,
      createTable.isPending,
    ]
  )

  // Stable identities so the memoized Resource.Header / Resource.Options / Resource.Table can
  // actually bail — inline object/element props would defeat their memo.
  const headerAside = useMemo(() => <ImportProgressMenu workspaceId={workspaceId} />, [workspaceId])

  const actionBar = useMemo(
    () => (
      <ResourceActionBar
        selectedCount={selectedRowIds.size}
        onMove={hasEditRole ? handleBulkMove : undefined}
        moveOptions={hasEditRole ? bulkMoveOptions : undefined}
        onDelete={hasEditRole ? handleBulkDelete : undefined}
        editPausedReason={editPausedReason}
        isLoading={bulkMoveTables.isPending || bulkDeleteTables.isPending}
        maxSelectable={MAX_TABLE_BATCH_ITEMS}
      />
    ),
    [
      selectedRowIds.size,
      hasEditRole,
      editPausedReason,
      handleBulkMove,
      bulkMoveOptions,
      handleBulkDelete,
      bulkMoveTables.isPending,
      bulkDeleteTables.isPending,
    ]
  )
  const filterConfig = useMemo(() => ({ content: filterContent }), [filterContent])

  const handleExportTableFromMenu = async () => {
    if (!activeTable) return
    try {
      const status = await exportTable(workspaceId, activeTable.id)
      if (status === 'processing') toast.success('Export started')
    } catch (err) {
      logger.error('Failed to export table:', err)
      toast.error("Couldn't export table")
    }
  }

  if (!isListPreferenceReady) return <TablesLoading />

  return (
    <>
      <Resource onContextMenu={handleContentContextMenu}>
        <Resource.Header
          icon={FOLDERED_RESOURCE_HEADERS.table.rootIcon}
          title={ROOT_LABEL}
          breadcrumbs={breadcrumbs}
          trailActions={openFolderActions}
          actions={headerActions}
          aside={headerAside}
          breadcrumbDrop={rowDragDropConfig.breadcrumb}
        />
        <Resource.Options
          search={searchConfig}
          sort={sortConfig}
          filterTags={filterTags}
          filter={filterConfig}
        />
        {error && (
          <ResourceLoadError
            message={getUserFacingErrorMessage(
              error,
              tablesBlocked ? "Couldn't load tables" : "Couldn't load the latest tables"
            )}
            isRetrying={isFetching}
            onRetry={() => void refetch()}
          />
        )}
        <FoldersLoadError read={foldersRead} />
        <Resource.Table
          virtualized
          columns={isSearching ? SEARCH_COLUMNS : COLUMNS}
          rows={rows}
          emptyState={
            listState === 'empty' ? (
              currentFolderId ? (
                'This folder is empty'
              ) : (
                'No tables yet'
              )
            ) : listState === 'no-results' ? (
              <ResourceNoResults
                noun='tables'
                search={debouncedSearchTerm}
                filterCount={filterTags.length}
                onClear={clearSearchAndFilters}
              />
            ) : undefined
          }
          selectable={hasEditRole ? selectableConfig : undefined}
          rowDragDrop={rowDragDropConfig}
          onRowClick={handleRowClick}
          onRowContextMenu={handleRowContextMenu}
          overlay={actionBar}
        />
      </Resource>

      <input
        ref={csvInputRef}
        type='file'
        className='hidden'
        onChange={handleCsvChange}
        disabled={uploading}
        accept='.csv,.tsv'
        multiple
      />

      <TablesListContextMenu
        isOpen={isListContextMenuOpen}
        position={listContextMenuPosition}
        onClose={closeListContextMenu}
        onCreateTable={canCreateTable && !tablesBlocked ? handleCreateTable : undefined}
        onCreateFolder={handleCreateFolder}
        onUploadCsv={canCreateTable && !tablesBlocked ? handleListUploadCsv : undefined}
        disableCreate={createTable.isPending}
        disableCreateFolder={createFolder.isPending}
        disableUpload={uploading}
        editPausedReason={editPausedReason}
      />

      <TableContextMenu
        isOpen={isRowContextMenuOpen && contextMenuKind === 'table'}
        position={rowContextMenuPosition}
        onClose={closeRowContextMenu}
        onOpenInNewTab={() => {
          if (activeTable)
            window.open(`/workspace/${workspaceId}/tables/${activeTable.id}`, '_blank')
        }}
        onCopyId={() => {
          if (activeTable) copyId(activeTable.id)
        }}
        onDelete={hasEditRole ? handleDeleteTableFromMenu : undefined}
        onRename={
          hasEditRole
            ? () => {
                if (activeTable) listRename.startRename(activeTable.id, activeTable.name)
              }
            : undefined
        }
        onImportCsv={hasEditRole ? () => setIsImportDialogOpen(true) : undefined}
        onExportCsv={canExportTable ? handleExportTableFromMenu : undefined}
        onTogglePin={handleTogglePin}
        pinned={activeTable ? pinnedTableIds.has(activeTable.id) : false}
        onMove={hasEditRole ? handleMoveTableFromMenu : undefined}
        moveOptions={hasEditRole ? activeMoveOptions : undefined}
        editPausedReason={editPausedReason}
        selectedCount={selectedRowIds.size}
      />

      <FolderContextMenu
        isOpen={isRowContextMenuOpen && contextMenuKind === 'folder'}
        position={rowContextMenuPosition}
        onClose={closeRowContextMenu}
        onOpenInNewTab={() => {
          if (activeFolder) {
            window.open(folderedResourceListHref('table', workspaceId, activeFolder.id), '_blank')
          }
        }}
        onRename={() => {
          if (activeFolder) startFolderRename(activeFolder)
        }}
        onCopyId={() => {
          if (activeFolder) copyId(activeFolder.id)
        }}
        onDelete={handleDeleteFolderFromMenu}
        onTogglePin={handleTogglePin}
        pinned={activeFolder ? pinnedFolderIds.has(activeFolder.id) : false}
        onMove={hasEditRole ? handleMoveFolderFromMenu : undefined}
        moveOptions={hasEditRole ? activeFolderMoveOptions : undefined}
        canEdit={hasEditRole}
        editPausedReason={editPausedReason}
        selectedCount={selectedRowIds.size}
      />

      {activeTable && (
        <ImportCsvDialog
          open={isImportDialogOpen}
          onOpenChange={(open) => {
            setIsImportDialogOpen(open)
            if (!open) setActiveTable(null)
          }}
          workspaceId={workspaceId}
          table={activeTable}
        />
      )}

      <DeleteTableModal
        open={isDeleteDialogOpen}
        onOpenChange={(open) => {
          setIsDeleteDialogOpen(open)
          if (!open) setActiveTable(null)
        }}
        name={activeTable?.name}
        rowCount={activeTable?.rowCount ?? 0}
        confirm={{
          label: 'Delete',
          onClick: () => void handleDelete(),
          pending: deleteTable.isPending,
          pendingLabel: 'Deleting…',
        }}
      />

      <ChipConfirmModal
        open={isDeleteFolderDialogOpen}
        onOpenChange={(open) => {
          setIsDeleteFolderDialogOpen(open)
          if (!open) setActiveFolder(null)
        }}
        title='Delete folder'
        text={[
          { text: activeFolder?.name ?? 'This folder', bold: true },
          ' and everything inside it are deleted. You can restore them from Recently deleted in Settings',
        ]}
        confirm={{
          label: 'Delete',
          onClick: handleDeleteFolder,
          pendingLabel: 'Deleting…',
        }}
      />

      <ChipConfirmModal
        open={isBulkDeleteDialogOpen}
        onOpenChange={setIsBulkDeleteDialogOpen}
        title='Delete selected'
        text={[
          { text: bulkDeleteLabel, bold: true },
          selectedFolderIds.length > 0
            ? ' and everything inside the selected folders are deleted. You can restore them from Recently deleted in Settings'
            : selectedTableIds.length === 1
              ? ' and all its rows are deleted. You can restore it from Recently deleted in Settings'
              : ' and all their rows are deleted. You can restore them from Recently deleted in Settings',
        ]}
        confirm={{
          label: 'Delete',
          onClick: confirmBulkDelete,
          pendingLabel: 'Deleting…',
        }}
      />
    </>
  )
}
