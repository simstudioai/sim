'use client'

import { useCallback, useMemo, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryStates } from 'nuqs'
import { workspacePath } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { usePageCommands } from '@/app/(product)/_components/command-menu/page-commands'
import { FilterMenu } from '@/app/(product)/_components/filter-menu/filter-menu'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { AccessRequired } from '@/app/(product)/_components/workspace/access-required/access-required'
import {
  descendantIndex,
  folderLocation,
  folderPath,
  folderRowId,
  moveDestinations,
  nextFolderName,
  parseRowId,
  reportBulkOutcome,
  type SortEntry,
  scopeItems,
  selectionAction,
  selectionName,
  sortEntries,
  splitRowIds,
} from '@/app/(product)/_components/workspace/resource-table/folder-tree'
import {
  folderHref,
  folderTrail,
  type ListPreference,
  sortActions,
} from '@/app/(product)/_components/workspace/resource-table/list-menus'
import {
  OwnerCell,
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
  LiveWorkspacePage,
  useWorkspaceNavigation,
  WorkspaceRecordPage,
} from '@/app/(product)/_components/workspace/workspace-page/workspace-page'
import type { WorkspaceRead } from '@/app/(product)/_components/workspace/workspace-session/model'
import { useMinuteClock } from '@/app/(product)/_lib/data/clock'
import {
  type ResourceFolder,
  SEARCH_DEBOUNCE_MS,
  useCreateFolder,
  useDebouncedSearchSetter,
  useDeleteFolderMutation,
  useFolderParam,
  useFolders,
  useInlineRename,
  useResourceListAccess,
  useResourceListPreferences,
  useSearchFilterValue,
  useUpdateFolder,
  useUrlSort,
  useWorkspaceMembersQuery,
} from '@/app/(product)/_lib/data/folders'
import { usePinItem, usePinnedIds, useUnpinItem } from '@/app/(product)/_lib/data/pins'
import {
  generateUniqueTableName,
  MAX_TABLE_BATCH_ITEMS,
  type TableDefinition,
  tablesListPreferenceConfig,
  tablesParsers,
  tablesSortParams,
  tablesUrlKeys,
  useBulkDeleteTables,
  useBulkMoveTables,
  useCreateTable,
  useDeleteTable,
  useRenameTable,
  useTableCsvExport,
  useTablesList,
  useWorkspaceTablesRoom,
} from '@/app/(product)/_lib/data/tables'
import { platformHref } from '@/app/(product)/_lib/navigation'
import { copyIdAction, openInNewTabAction, pinAction } from '@/app/(product)/_lib/shared/row-links'
import { formatRelativeTime, LOCALE } from '@/app/(product)/_lib/shared/time'

const ROOT_LABEL = 'Tables'
const ROW_MIME = 'application/x-sim-workspace-table-rows'
const EMPTY_TABLES: TableDefinition[] = []
const EMPTY_FOLDERS: ResourceFolder[] = []

const COLUMNS: readonly ResourceColumn[] = [
  { id: 'columns', label: 'Columns', numeric: true, dropOrder: 3 },
  { id: 'rows', label: 'Rows', numeric: true, dropOrder: 5 },
  { id: 'created', label: 'Created', dropOrder: 1 },
  { id: 'owner', label: 'Owner', dropOrder: 2 },
  { id: 'updated', label: 'Last updated', dropOrder: 6 },
]
const SEARCH_COLUMNS: readonly ResourceColumn[] = [
  ...COLUMNS,
  { id: 'location', label: 'Location', dropOrder: 4 },
]
const SORTS = [
  { id: 'name', label: 'Name' },
  { id: 'columns', label: 'Columns' },
  { id: 'rows', label: 'Rows' },
  { id: 'created', label: 'Created' },
  { id: 'owner', label: 'Owner' },
  { id: 'updated', label: 'Last updated' },
] as const
const ROW_COUNTS = [
  { value: 'empty', label: 'Empty' },
  { value: 'small', label: 'Small (1–100)' },
  { value: 'large', label: 'Large (101+)' },
]

type Item = { kind: 'table'; table: TableDefinition } | { kind: 'folder'; folder: ResourceFolder }

type Confirm =
  | { kind: 'table'; table: TableDefinition }
  | { kind: 'folder'; folder: ResourceFolder }
  | { kind: 'bulk'; tableIds: string[]; folderIds: string[]; name: string }

function timeOf(value: Date | string) {
  return new Date(value).getTime()
}

interface TableListProps {
  workspaceId: string
}

/**
 * The workspace's tables and table folders as one list. Folders open in place and tables open
 * their grid; search spans every folder, and filters, sort, pins, moves and deletes work as they do
 * on the legacy page, without its CSV import.
 */
export function TableList({ workspaceId }: TableListProps) {
  const { push, search: searchParams } = useWorkspaceNavigation()
  const now = useMinuteClock()
  const access = useResourceListAccess(workspaceId, 'hideTablesTab')
  const canEdit = access.canEdit
  const canCreateTable = canEdit && access.isCapabilityAllowed('tables.create')
  const canExportTable = access.isCapabilityAllowed('tables.export')
  const { exportCsv } = useTableCsvExport(workspaceId)

  // A `workspace-tables-changed` broadcast refetches the list and its folders, as legacy's does.
  useWorkspaceTablesRoom(workspaceId)
  const tablesQuery = useTablesList(workspaceId)
  const tables = tablesQuery.data ?? EMPTY_TABLES
  const membersQuery = useWorkspaceMembersQuery(workspaceId)
  const foldersQuery = useFolders(workspaceId, { resourceType: 'table' })
  const folders = foldersQuery.data ?? EMPTY_FOLDERS
  const foldersResolved = foldersQuery.data !== undefined && !foldersQuery.isPlaceholderData
  const folderById = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders])
  const memberById = useMemo(
    () => new Map((membersQuery.data ?? []).map((member) => [member.userId, member])),
    [membersQuery.data]
  )
  const tableById = useMemo(() => new Map(tables.map((table) => [table.id, table])), [tables])
  const descendants = useMemo(() => descendantIndex(folders), [folders])
  const [folderId, setFolderId] = useFolderParam(foldersResolved ? folderById : null)
  const pinnedTables = usePinnedIds(workspaceId, 'table')
  const pinnedFolders = usePinnedIds(workspaceId, 'folder')
  const pinItem = usePinItem()
  const unpinItem = useUnpinItem()

  const createTable = useCreateTable(workspaceId)
  const renameTable = useRenameTable(workspaceId)
  const deleteTable = useDeleteTable(workspaceId)
  const bulkMove = useBulkMoveTables(workspaceId)
  const bulkDelete = useBulkDeleteTables(workspaceId)
  const createFolder = useCreateFolder()
  const updateFolder = useUpdateFolder()
  const deleteFolder = useDeleteFolderMutation()

  const [filters, setFilters] = useQueryStates(tablesParsers, tablesUrlKeys)
  const { sort, dir, onSort: applySort } = useUrlSort(tablesSortParams, tablesUrlKeys)
  const preference = useMemo(
    () => ({
      sort: { column: sort, direction: dir },
      filters: { rows: filters.rows, owner: filters.owner },
    }),
    [sort, dir, filters.rows, filters.owner]
  )
  const preferences = useResourceListPreferences({
    workspaceId,
    config: tablesListPreferenceConfig,
    preference,
    applyPreference: useCallback(
      (next: ListPreference) => {
        void setFilters({
          rows: [...(next.filters.rows ?? [])],
          owner: [...(next.filters.owner ?? [])],
        })
        applySort(next.sort.column, next.sort.direction)
      },
      [applySort, setFilters]
    ),
  })
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setFilters({ search: value }, options)
  )
  const search = useSearchFilterValue(filters.search, SEARCH_DEBOUNCE_MS)
  const searching = search.trim().length > 0
  const filtered = filters.rows.length > 0 || filters.owner.length > 0

  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<ResourceFolder | null>(null)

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
          .mutateAsync({ workspaceId, resourceType: 'table', id: row.id, updates: { name } })
          .catch((error: unknown) => {
            toast.error(getErrorMessage(error, 'Failed to rename folder'))
            throw error
          })
      return renameTable.mutateAsync({ tableId: row.id, name })
    },
  })

  const items = useMemo(() => {
    const parentOfTable = (table: TableDefinition) => {
      const parent = table.folderId ?? null
      return !foldersResolved || !parent || folderById.has(parent) ? parent : null
    }
    const shownFolders = scopeItems(folders, {
      folderId,
      search,
      parentOf: (folder) => folder.parentId ?? null,
      searchText: (folder) => [folder.name],
    })
    const shownTables = scopeItems(tables, {
      folderId,
      search,
      parentOf: parentOfTable,
      searchText: (table) => [table.name],
    }).filter(
      (table) =>
        (!filters.rows.length ||
          (filters.rows.includes('empty') && table.rowCount === 0) ||
          (filters.rows.includes('small') && table.rowCount >= 1 && table.rowCount <= 100) ||
          (filters.rows.includes('large') && table.rowCount > 100)) &&
        (!filters.owner.length || filters.owner.includes(table.createdBy))
    )
    const pinsLead = !searching && !filtered
    const ownerName = (userId: string) => memberById.get(userId)?.name ?? null
    const entries: SortEntry<Item>[] = [
      ...shownFolders.map((folder) => ({
        item: { kind: 'folder' as const, folder },
        pinned: pinsLead && pinnedFolders.has(folder.id),
        name: folder.name,
        key:
          sort === 'columns' || sort === 'rows'
            ? null
            : sort === 'created'
              ? timeOf(folder.createdAt)
              : sort === 'updated'
                ? timeOf(folder.updatedAt)
                : sort === 'owner'
                  ? ownerName(folder.userId)
                  : folder.name,
      })),
      ...shownTables.map((table) => ({
        item: { kind: 'table' as const, table },
        pinned: pinsLead && pinnedTables.has(table.id),
        name: table.name,
        key:
          sort === 'columns'
            ? table.schema.columns.length
            : sort === 'rows'
              ? table.rowCount
              : sort === 'created'
                ? timeOf(table.createdAt)
                : sort === 'updated'
                  ? timeOf(table.updatedAt)
                  : sort === 'owner'
                    ? ownerName(table.createdBy)
                    : table.name,
      })),
    ]
    return sortEntries(entries, dir).map((entry) => entry.item)
  }, [
    folders,
    tables,
    folderId,
    search,
    searching,
    filtered,
    filters.rows,
    filters.owner,
    folderById,
    foldersResolved,
    memberById,
    pinnedFolders,
    pinnedTables,
    sort,
    dir,
  ])

  const rowIds = useMemo(
    () =>
      items.map((item) => (item.kind === 'folder' ? folderRowId(item.folder.id) : item.table.id)),
    [items]
  )
  const requestBulkDelete = () => {
    const { folderIds, resourceIds } = splitRowIds(selection.selected)
    if (!folderIds.length && !resourceIds.length) return
    if (folderIds.length + resourceIds.length > MAX_TABLE_BATCH_ITEMS) {
      toast.error(`Select ${MAX_TABLE_BATCH_ITEMS} or fewer items to delete at once`)
      return
    }
    setConfirm({
      kind: 'bulk',
      tableIds: resourceIds,
      folderIds,
      name: selectionName(
        folderIds.length + resourceIds.length,
        resourceIds.length
          ? tableById.get(resourceIds[0])?.name
          : folderById.get(folderIds[0])?.name
      ),
    })
  }
  const selection = useResourceSelection({
    rowIds,
    onDelete: canEdit ? requestBulkDelete : undefined,
    keyboardBlocked: listRename.editingId !== null || confirm !== null,
  })

  const moveRows = (move: RowMove, target: string | null) => {
    const tableIds = move.resourceIds.filter(
      (id) => (tableById.get(id)?.folderId ?? null) !== target
    )
    const folderIds = move.folderIds.filter(
      (id) => (folderById.get(id)?.parentId ?? null) !== target
    )
    if (!tableIds.length && !folderIds.length) return
    if (tableIds.length + folderIds.length > MAX_TABLE_BATCH_ITEMS) {
      toast.error(`Select ${MAX_TABLE_BATCH_ITEMS} or fewer items to move at once`)
      return
    }
    bulkMove.mutate(
      { tableIds, folderIds, targetFolderId: target },
      {
        onSuccess: (result) => {
          selection.clear()
          reportBulkOutcome(result, 'moved')
        },
      }
    )
  }

  const drag = useResourceDrag({
    mime: ROW_MIME,
    enabled: canEdit,
    renamingId: listRename.editingId,
    rowIds,
    selection: canEdit ? selection : undefined,
    parentOf: (rowId) => {
      const row = parseRowId(rowId)
      return row.kind === 'folder'
        ? folderById.get(row.id)?.parentId
        : tableById.get(row.id)?.folderId
    },
    descendants,
    labelOf: (rowId) => {
      const row = parseRowId(rowId)
      return row.kind === 'folder'
        ? (folderById.get(row.id)?.name ?? 'Folder')
        : (tableById.get(row.id)?.name ?? 'Table')
    },
    onMove: moveRows,
    currentFolderId: folderId,
    bodyFolderId: searching ? undefined : folderId,
    onNavigate: (id, options) => setFolderId(id, options),
  })

  const handleCreateTable = async () => {
    try {
      const result = await createTable.mutateAsync({
        name: generateUniqueTableName(tables.map((table) => table.name)),
        folderId,
        schema: { columns: [{ name: 'name', type: 'string' }] },
        initialRowCount: 1,
      })
      const tableId = result?.data?.table?.id
      if (tableId) push(tableHref(tableId))
    } catch {
      // The create mutation raises its own failure toast.
    }
  }

  const handleCreateFolder = async () => {
    try {
      const folder = await createFolder.mutateAsync({
        workspaceId,
        resourceType: 'table',
        name: nextFolderName(folders, folderId),
        parentId: folderId ?? undefined,
      })
      setSearch('')
      listRename.startRename(folderRowId(folder.id), folder.name)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to create folder'))
    }
  }

  const tableHref = (tableId: string) =>
    platformHref(
      `${workspacePath(workspaceId, 'tables')}/${encodeURIComponent(tableId)}`,
      searchParams
    )

  const togglePin = (resourceType: 'table' | 'folder', id: string, pinned: boolean) =>
    (pinned ? unpinItem : pinItem).mutate({ workspaceId, resourceType, resourceId: id })

  const selectionMove = (excludeFolders: readonly string[]): MenuAction => {
    const { folderIds, resourceIds } = splitRowIds(selection.selected)
    return {
      id: 'move',
      label: selectionAction('Move', selection.selected.size, 'Move to'),
      icon: 'arrow-right',
      children: moveDestinations({
        folders,
        rootLabel: ROOT_LABEL,
        exclude: excludeFolders,
        descendants,
        onMove: (target) => moveRows({ folderIds, resourceIds }, target),
      }),
    }
  }

  const multiActions = (): MenuAction[] => {
    const { folderIds } = splitRowIds(selection.selected)
    const count = selection.selected.size
    return [
      selectionMove(folderIds),
      {
        id: 'delete',
        label: selectionAction('Delete', count),
        icon: 'trash',
        destructive: true,
        separatorBefore: true,
        onSelect: requestBulkDelete,
      },
    ]
  }

  const tableActions = (table: TableDefinition): MenuAction[] => {
    if (selection.selected.size > 1 && selection.selected.has(table.id)) return multiActions()
    const pinned = pinnedTables.has(table.id)
    return [
      pinAction(pinned, () => togglePin('table', table.id, pinned)),
      openInNewTabAction(tableHref(table.id)),
      copyIdAction(table.id),
      ...(canExportTable
        ? [
            {
              id: 'export',
              label: 'Export CSV',
              icon: 'I049' as const,
              disabled: table.rowCount === 0,
              onSelect: () => void exportCsv(table.id),
            },
          ]
        : []),
      {
        id: 'rename',
        label: 'Rename',
        icon: 'I036',
        disabled: !canEdit,
        onSelect: () => listRename.startRename(table.id, table.name),
      },
      ...(canEdit
        ? [
            {
              id: 'move',
              label: 'Move to',
              icon: 'arrow-right' as const,
              children: moveDestinations({
                folders,
                rootLabel: ROOT_LABEL,
                onMove: (target) => moveRows({ folderIds: [], resourceIds: [table.id] }, target),
              }),
            },
          ]
        : []),
      {
        id: 'delete',
        label: 'Delete',
        icon: 'trash',
        destructive: true,
        separatorBefore: true,
        disabled: !canEdit,
        onSelect: () => setConfirm({ kind: 'table', table }),
      },
    ]
  }

  const folderActions = (folder: ResourceFolder, inList: boolean): MenuAction[] => {
    if (inList && selection.selected.size > 1 && selection.selected.has(folderRowId(folder.id)))
      return multiActions()
    const pinned = pinnedFolders.has(folder.id)
    return [
      pinAction(pinned, () => togglePin('folder', folder.id, pinned)),
      ...(inList ? [openInNewTabAction(hrefFor(folder.id))] : []),
      copyIdAction(folder.id),
      ...(canEdit
        ? [
            {
              id: 'rename',
              label: 'Rename',
              icon: 'I036' as const,
              onSelect: () =>
                inList
                  ? listRename.startRename(folderRowId(folder.id), folder.name)
                  : setRenamingFolder(folder),
            },
            ...(inList
              ? [
                  {
                    id: 'move',
                    label: 'Move to',
                    icon: 'arrow-right' as const,
                    children: moveDestinations({
                      folders,
                      rootLabel: ROOT_LABEL,
                      exclude: [folder.id],
                      descendants,
                      onMove: (target) =>
                        moveRows({ folderIds: [folder.id], resourceIds: [] }, target),
                    }),
                  },
                ]
              : []),
          ]
        : []),
      ...(canEdit
        ? [
            {
              id: 'delete',
              label: 'Delete',
              icon: 'trash' as const,
              destructive: true,
              separatorBefore: true,
              onSelect: () => setConfirm({ kind: 'folder', folder }),
            },
          ]
        : []),
    ]
  }

  const rows: ResourceRow[] = items.map((item) => {
    if (item.kind === 'folder') {
      const { folder } = item
      const owner = memberById.get(folder.userId)
      return {
        id: folderRowId(folder.id),
        name: folder.name,
        folder: true,
        pinned: pinnedFolders.has(folder.id),
        onOpen: () => openFolder(folder.id),
        cells: {
          created: formatRelativeTime(timeOf(folder.createdAt), now),
          owner: owner && <OwnerCell name={owner.name} image={owner.image} />,
          updated: formatRelativeTime(timeOf(folder.updatedAt), now),
          location: searching && folderLocation(folderById, folder.parentId, ROOT_LABEL),
        },
      }
    }
    const { table } = item
    const owner = memberById.get(table.createdBy)
    return {
      id: table.id,
      name: table.name,
      pinned: pinnedTables.has(table.id),
      href: tableHref(table.id),
      cells: {
        columns: table.schema.columns.length.toLocaleString(LOCALE),
        rows: table.rowCount.toLocaleString(LOCALE),
        created: formatRelativeTime(timeOf(table.createdAt), now),
        owner: owner && <OwnerCell name={owner.name} image={owner.image} />,
        updated: formatRelativeTime(timeOf(table.updatedAt), now),
        location: searching && folderLocation(folderById, table.folderId, ROOT_LABEL),
      },
    }
  })

  const clearFilters = () => {
    preferences.clearFilters()
  }
  const memberOptions = (membersQuery.data ?? []).map((member) => ({
    value: member.userId,
    label: member.name,
  }))
  /** Known only once the permission group answers, so a hidden tab's folder is never named. */
  const currentFolder = folderId && access.settled ? folderById.get(folderId) : undefined
  /**
   * The URL decides the page's frame, so an open folder's never waits for the folder to be read. When
   * it cannot be, the tabs stay as the way back.
   */
  const inFolder = folderId !== null && !access.hidden && !foldersQuery.isLoadingError
  const hrefFor = (id: string | null) =>
    folderHref(workspacePath(workspaceId, 'tables'), searchParams, id)

  const createActions: MenuAction[] = canEdit
    ? [
        {
          id: 'new-folder',
          label: 'New folder',
          icon: 'I100',
          disabled: createFolder.isPending,
          onSelect: () => void handleCreateFolder(),
        },
        ...(canCreateTable
          ? [
              {
                id: 'new-table',
                label: 'New table',
                icon: 'I074' as const,
                disabled: createTable.isPending,
                onSelect: () => void handleCreateTable(),
              },
            ]
          : []),
      ]
    : []

  usePageCommands(
    canEdit && !access.hidden
      ? [
          ...(canCreateTable
            ? [
                {
                  id: 'tables-new-table',
                  label: 'New table',
                  run: () => {
                    if (!createTable.isPending) void handleCreateTable()
                  },
                },
              ]
            : []),
          {
            id: 'tables-new-folder',
            label: 'New folder',
            run: () => {
              if (!createFolder.isPending) void handleCreateFolder()
            },
          },
        ]
      : []
  )

  const searchField = (
    <SearchField
      variant='quiet'
      label='Search tables'
      placeholder='Search tables…'
      value={filters.search}
      onValueChange={setSearch}
    />
  )
  const controls = (
    <>
      {filtered && (
        <Button iconLeft='I105' onClick={clearFilters}>
          Clear filters
        </Button>
      )}
      <FilterMenu
        label='Filter tables'
        filters={[
          {
            label: 'Row counts',
            choices: ROW_COUNTS,
            selected: filters.rows,
            multiple: true,
            onChange: (next) => preferences.setFilter('rows', next),
          },
          {
            label: 'Owners',
            choices: memberOptions,
            selected: filters.owner,
            multiple: true,
            onChange: (next) => preferences.setFilter('owner', next),
          },
        ]}
      />
      <Menu
        label='Sort tables'
        icon='I050'
        triggerSize='default'
        align='end'
        actions={sortActions({ columns: SORTS, sort, dir, onSort: preferences.setSort })}
      />
      {inFolder && (
        <Menu
          label='Folder options'
          icon='I108'
          triggerSize='default'
          disabled={!currentFolder}
          actions={currentFolder ? folderActions(currentFolder, false) : []}
        />
      )}
      {canEdit && (
        <Button
          iconLeft='I100'
          disabled={createFolder.isPending}
          onClick={() => void handleCreateFolder()}
        >
          New folder
        </Button>
      )}
      {canCreateTable && (
        <Button
          iconLeft='I074'
          disabled={createTable.isPending}
          onClick={() => void handleCreateTable()}
        >
          New table
        </Button>
      )}
    </>
  )

  const failedRead = [tablesQuery, foldersQuery].find(
    (query) => query.isError && query.data === undefined
  )
  /**
   * An applied member filter keeps narrowing the list while a failed members read hides its
   * control, so that failure is the list's own until it reads again.
   */
  const failedMembersRead =
    filters.owner.length > 0 && membersQuery.isError && membersQuery.data === undefined
  const read: WorkspaceRead = failedRead
    ? {
        status: 'error',
        message: 'Tables could not be loaded.',
        retrying: failedRead.isFetching,
        onRetry: () => void failedRead.refetch(),
      }
    : failedMembersRead
      ? {
          status: 'error',
          message: 'Workspace members could not be loaded.',
          retrying: membersQuery.isFetching,
          onRetry: () => void membersQuery.refetch(),
        }
      : !access.settled ||
          (!access.hidden && (tablesQuery.isPending || !foldersResolved || !preferences.isReady))
        ? { status: 'pending' }
        : { status: 'ready' }
  /** The table holds its header and toolbar while its rows load, so pending replaces nothing. */
  const shownRead = read.status === 'pending' ? undefined : read

  const empty =
    searching || filtered
      ? 'No matching tables'
      : folderId
        ? 'This folder is empty'
        : 'No tables yet'

  const trail = (
    <Breadcrumbs
      label='Location'
      items={folderTrail({
        rootLabel: ROOT_LABEL,
        chain: folderPath(folderById, currentFolder?.id ?? null),
        hrefFor,
        drop: drag.crumb,
      })}
    />
  )
  const listPage = (
    <>
      {access.hidden ? (
        <AccessRequired
          workspaceId={workspaceId}
          configKey='hideTablesTab'
          onRefresh={access.refresh}
        />
      ) : (
        <ResourceTable
          bounded
          label='Tables'
          columns={searching ? SEARCH_COLUMNS : COLUMNS}
          rows={rows}
          pending={read.status === 'pending'}
          search={searchField}
          controls={controls}
          rowActions={(row) => {
            const parsed = parseRowId(row.id)
            if (parsed.kind === 'folder') {
              const folder = folderById.get(parsed.id)
              return folder ? folderActions(folder, true) : []
            }
            const table = tableById.get(parsed.id)
            return table ? tableActions(table) : []
          }}
          backgroundActions={createActions}
          selection={canEdit ? selection : undefined}
          bulkActions={
            canEdit
              ? [
                  selectionMove(splitRowIds(selection.selected).folderIds),
                  {
                    id: 'delete',
                    label: 'Delete',
                    icon: 'trash',
                    destructive: true,
                    disabled: bulkMove.isPending || bulkDelete.isPending,
                    onSelect: requestBulkDelete,
                  },
                ]
              : undefined
          }
          bulkLimit={MAX_TABLE_BATCH_ITEMS}
          rename={
            listRename.editingId
              ? {
                  rowId: listRename.editingId,
                  value: listRename.editValue,
                  saving: listRename.isSaving,
                  onChange: listRename.setEditValue,
                  onSubmit: () => void listRename.submitRename(),
                  onCancel: listRename.cancelRename,
                }
              : null
          }
          drag={drag}
          empty={empty}
        />
      )}
      <AlertDialog
        target={confirm}
        onClose={() => setConfirm(null)}
        title={(target) =>
          `Delete ${
            target.kind === 'table'
              ? target.table.name
              : target.kind === 'folder'
                ? target.folder.name
                : target.name
          }`
        }
        description={(target) =>
          target.kind === 'table'
            ? `All ${target.table.rowCount.toLocaleString(LOCALE)} rows will be removed. You can restore it from Recently deleted in Settings.`
            : target.kind === 'folder'
              ? 'Every table and subfolder inside it will be deleted too. You can restore those tables from Recently deleted in Settings.'
              : `${
                  target.folderIds.length
                    ? 'Every table and subfolder inside the selected folders will be deleted too.'
                    : 'All of their rows will be removed.'
                } You can restore those tables from Recently deleted in Settings.`
        }
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (target) => {
          if (target.kind === 'table') {
            await deleteTable.mutateAsync(target.table.id)
            return
          }
          if (target.kind === 'folder') {
            await deleteFolder.mutateAsync({
              workspaceId,
              resourceType: 'table',
              id: target.folder.id,
            })
            if (folderId === target.folder.id)
              setFolderId(target.folder.parentId, { history: 'replace' })
            return
          }
          const result = await bulkDelete.mutateAsync({
            tableIds: target.tableIds,
            folderIds: target.folderIds,
          })
          selection.clear()
          reportBulkOutcome(result, 'deleted')
        }}
      />
      <RenameDialog
        target={renamingFolder}
        noun='folder'
        onClose={() => setRenamingFolder(null)}
        onRename={(id, name) =>
          updateFolder.mutateAsync({ workspaceId, resourceType: 'table', id, updates: { name } })
        }
      />
    </>
  )
  return inFolder ? (
    <WorkspaceRecordPage trail={trail} controls={null} read={shownRead} layout='fill'>
      {listPage}
    </WorkspaceRecordPage>
  ) : (
    <LiveWorkspacePage
      workspaceId={workspaceId}
      current='tables'
      read={shownRead}
      table={!access.hidden}
    >
      {listPage}
    </LiveWorkspacePage>
  )
}
