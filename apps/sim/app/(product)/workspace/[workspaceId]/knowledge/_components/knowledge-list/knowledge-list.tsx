'use client'

import { useCallback, useMemo, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Breadcrumbs } from '@sim/emcn/breadcrumbs'
import { Button } from '@sim/emcn/button'
import { Icon } from '@sim/emcn/icon'
import { Menu, type MenuAction } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { Stack } from '@sim/emcn/stack'
import { getErrorMessage } from '@sim/utils/errors'
import { usePathname, useSearchParams } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { workspacePath } from '@/lib/navigation/paths'
import { toast } from '@/lib/toast/sink'
import { usePageCommands } from '@/app/(product)/_components/command-menu/page-commands'
import { FilterMenu } from '@/app/(product)/_components/filter-menu/filter-menu'
import { RenameDialog } from '@/app/(product)/_components/rename-dialog/rename-dialog'
import { AccessRequired } from '@/app/(product)/_components/workspace/access-required/access-required'
import { BaseTagsModal } from '@/app/(product)/_components/workspace/knowledge/base-tags-modal/base-tags-modal'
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
  RecordButton,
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
import {
  connectorDisplayName,
  downloadKnowledgeBaseExport,
  type KnowledgeBaseData,
  knowledgeListPreferenceConfig,
  knowledgeParsers,
  knowledgeSortParams,
  knowledgeUrlOptions,
  MAX_KNOWLEDGE_BATCH_ITEMS,
  useBulkDeleteKnowledgeBases,
  useBulkMoveKnowledgeBases,
  useKnowledgeBasesQuery,
  useUpdateKnowledgeBase,
} from '@/app/(product)/_lib/data/knowledge'
import { usePinItem, usePinnedIds, useUnpinItem } from '@/app/(product)/_lib/data/pins'
import { platformHref } from '@/app/(product)/_lib/navigation'
import { copyIdAction, openInNewTabAction, pinAction } from '@/app/(product)/_lib/shared/row-links'
import { formatRelativeTime, LOCALE } from '@/app/(product)/_lib/shared/time'
import { CreateBaseModal } from '@/app/(product)/workspace/[workspaceId]/knowledge/_components/create-base-modal/create-base-modal'
import { DeleteBaseModal } from '@/app/(product)/workspace/[workspaceId]/knowledge/_components/delete-base-modal/delete-base-modal'
import { EditBaseModal } from '@/app/(product)/workspace/[workspaceId]/knowledge/_components/edit-base-modal/edit-base-modal'

const ROOT_LABEL = 'Knowledge bases'
const ROW_MIME = 'application/x-sim-workspace-knowledge-rows'
const EMPTY_BASES: KnowledgeBaseData[] = []
const EMPTY_FOLDERS: ResourceFolder[] = []
const SEARCH_INDEX_FOLDER = 'Delete the search knowledge base first'

const COLUMNS: readonly ResourceColumn[] = [
  { id: 'documents', label: 'Documents', numeric: true, dropOrder: 6 },
  { id: 'tokens', label: 'Tokens', numeric: true, dropOrder: 3 },
  { id: 'connectors', label: 'Connectors', dropOrder: 4 },
  { id: 'created', label: 'Created', dropOrder: 1 },
  { id: 'owner', label: 'Owner', dropOrder: 2 },
  { id: 'updated', label: 'Last updated', dropOrder: 7 },
]
const SEARCH_COLUMNS: readonly ResourceColumn[] = [
  ...COLUMNS,
  { id: 'location', label: 'Location', dropOrder: 5 },
]
const SORTS = [
  { id: 'name', label: 'Name' },
  { id: 'documents', label: 'Documents' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'created', label: 'Created' },
  { id: 'owner', label: 'Owner' },
  { id: 'updated', label: 'Last updated' },
] as const
const CONNECTOR_FILTERS = [
  { value: 'connected', label: 'With connectors' },
  { value: 'unconnected', label: 'Without connectors' },
]
const CONTENT_FILTERS = [
  { value: 'has-docs', label: 'Has documents' },
  { value: 'empty', label: 'Empty' },
]

type Item = { kind: 'base'; base: KnowledgeBaseData } | { kind: 'folder'; folder: ResourceFolder }
type Confirm =
  | { kind: 'folder'; folder: ResourceFolder }
  | { kind: 'bulk'; baseIds: string[]; folderIds: string[]; name: string }

function timeOf(value: Date | string) {
  return new Date(value).getTime()
}

interface KnowledgeListProps {
  workspaceId: string
}

/**
 * The workspace's knowledge bases and their folders as one list, with search (name and
 * description), filters, sort, pins, moves, deletes, and the create, edit and tag dialogs.
 */
export function KnowledgeList({ workspaceId }: KnowledgeListProps) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const now = useMinuteClock()
  const access = useResourceListAccess(workspaceId, 'hideKnowledgeBaseTab')
  const { canEdit, canAdmin } = access

  const basesQuery = useKnowledgeBasesQuery(workspaceId, { includeCounts: true })
  const bases = basesQuery.data ?? EMPTY_BASES
  const membersQuery = useWorkspaceMembersQuery(workspaceId)
  const foldersQuery = useFolders(workspaceId, { resourceType: 'knowledge_base' })
  const folders = foldersQuery.data ?? EMPTY_FOLDERS
  const foldersResolved = foldersQuery.data !== undefined && !foldersQuery.isPlaceholderData
  const folderById = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders])
  const memberById = useMemo(
    () => new Map((membersQuery.data ?? []).map((member) => [member.userId, member])),
    [membersQuery.data]
  )
  const baseById = useMemo(() => new Map(bases.map((base) => [base.id, base])), [bases])
  const descendants = useMemo(() => descendantIndex(folders), [folders])
  const [folderId, setFolderId] = useFolderParam(foldersResolved ? folderById : null)
  const pinnedBases = usePinnedIds(workspaceId, 'knowledge_base')
  const pinnedFolders = usePinnedIds(workspaceId, 'folder')
  const pinItem = usePinItem()
  const unpinItem = useUnpinItem()

  const updateBase = useUpdateKnowledgeBase()
  const bulkMove = useBulkMoveKnowledgeBases(workspaceId)
  const bulkDelete = useBulkDeleteKnowledgeBases(workspaceId)
  const createFolder = useCreateFolder()
  const updateFolder = useUpdateFolder()
  const deleteFolder = useDeleteFolderMutation()

  const [filters, setFilters] = useQueryStates(knowledgeParsers, knowledgeUrlOptions)
  const { sort, dir, onSort: applySort } = useUrlSort(knowledgeSortParams, knowledgeUrlOptions)
  const preference = useMemo(
    () => ({
      sort: { column: sort, direction: dir },
      filters: { connector: filters.connector, content: filters.content, owner: filters.owner },
    }),
    [sort, dir, filters.connector, filters.content, filters.owner]
  )
  const preferences = useResourceListPreferences({
    workspaceId,
    config: knowledgeListPreferenceConfig,
    preference,
    applyPreference: useCallback(
      (next: ListPreference) => {
        void setFilters({
          connector: [...(next.filters.connector ?? [])],
          content: [...(next.filters.content ?? [])],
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
  const filtered =
    filters.connector.length > 0 || filters.content.length > 0 || filters.owner.length > 0

  const [creating, setCreating] = useState(false)
  const canCreateBase = canEdit && access.isCapabilityAllowed('knowledge.create')
  const [editing, setEditing] = useState<KnowledgeBaseData | null>(null)
  const [deleting, setDeleting] = useState<KnowledgeBaseData | null>(null)
  const [tagsFor, setTagsFor] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [renamingFolder, setRenamingFolder] = useState<ResourceFolder | null>(null)

  /** Folders holding the workspace search index: deleting one would take the index with it. */
  const searchIndexFolders = useMemo(() => {
    const held = new Set<string>()
    for (const base of bases) {
      if (!base.isSearchIndex) continue
      let current = base.folderId
      while (current && !held.has(current)) {
        held.add(current)
        current = folderById.get(current)?.parentId ?? null
      }
    }
    return held
  }, [bases, folderById])
  const canDeleteBase = (base: KnowledgeBaseData | undefined) =>
    Boolean(base && canEdit && (!base.isSearchIndex || canAdmin))
  const canDeleteFolder = (id: string) => canEdit && !searchIndexFolders.has(id)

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
          .mutateAsync({
            workspaceId,
            resourceType: 'knowledge_base',
            id: row.id,
            updates: { name },
          })
          .catch((error: unknown) => {
            toast.error(getErrorMessage(error, 'Failed to rename folder'))
            throw error
          })
      return updateBase.mutateAsync({ knowledgeBaseId: row.id, updates: { name } })
    },
  })

  const items = useMemo(() => {
    const shownFolders = scopeItems(folders, {
      folderId,
      search,
      parentOf: (folder) => folder.parentId ?? null,
      searchText: (folder) => [folder.name],
    })
    const shownBases = scopeItems(bases, {
      folderId,
      search,
      parentOf: (base) => {
        const parent = base.folderId ?? null
        return !foldersResolved || !parent || folderById.has(parent) ? parent : null
      },
      searchText: (base) => [base.name, base.description],
    }).filter((base) => {
      const connected = (base.connectorTypes?.length ?? 0) > 0
      const documents = base.docCount ?? 0
      return (
        (!filters.connector.length ||
          (filters.connector.includes('connected') && connected) ||
          (filters.connector.includes('unconnected') && !connected)) &&
        (!filters.content.length ||
          (filters.content.includes('has-docs') && documents > 0) ||
          (filters.content.includes('empty') && documents === 0)) &&
        (!filters.owner.length || filters.owner.includes(base.userId))
      )
    })
    const pinsLead = !searching && !filtered
    const ownerName = (userId: string) => memberById.get(userId)?.name ?? null
    const entries: SortEntry<Item>[] = [
      ...shownFolders.map((folder) => ({
        item: { kind: 'folder' as const, folder },
        pinned: pinsLead && pinnedFolders.has(folder.id),
        name: folder.name,
        key:
          sort === 'documents' || sort === 'tokens' || sort === 'connectors'
            ? null
            : sort === 'created'
              ? timeOf(folder.createdAt)
              : sort === 'updated'
                ? timeOf(folder.updatedAt)
                : sort === 'owner'
                  ? ownerName(folder.userId)
                  : folder.name,
      })),
      ...shownBases.map((base) => ({
        item: { kind: 'base' as const, base },
        pinned: pinsLead && pinnedBases.has(base.id),
        name: base.name,
        key:
          sort === 'documents'
            ? (base.docCount ?? 0)
            : sort === 'tokens'
              ? (base.tokenCount ?? 0)
              : sort === 'connectors'
                ? (base.connectorTypes?.length ?? 0)
                : sort === 'created'
                  ? timeOf(base.createdAt)
                  : sort === 'updated'
                    ? timeOf(base.updatedAt)
                    : sort === 'owner'
                      ? ownerName(base.userId)
                      : base.name,
      })),
    ]
    return sortEntries(entries, dir).map((entry) => entry.item)
  }, [
    folders,
    bases,
    folderId,
    search,
    searching,
    filtered,
    filters.connector,
    filters.content,
    filters.owner,
    folderById,
    foldersResolved,
    memberById,
    pinnedFolders,
    pinnedBases,
    sort,
    dir,
  ])

  const rowIds = useMemo(
    () =>
      items.map((item) => (item.kind === 'folder' ? folderRowId(item.folder.id) : item.base.id)),
    [items]
  )
  const selectionDeletable = (ids: Iterable<string>) => {
    const { folderIds, resourceIds } = splitRowIds(ids)
    return (
      canEdit &&
      resourceIds.every((id) => canDeleteBase(baseById.get(id))) &&
      folderIds.every(canDeleteFolder)
    )
  }
  const requestBulkDelete = () => {
    const { folderIds, resourceIds } = splitRowIds(selection.selected)
    if (!folderIds.length && !resourceIds.length) return
    if (!selectionDeletable(selection.selected)) return
    if (folderIds.length + resourceIds.length > MAX_KNOWLEDGE_BATCH_ITEMS) {
      toast.error(`Select ${MAX_KNOWLEDGE_BATCH_ITEMS} or fewer items to delete at once`)
      return
    }
    setConfirm({
      kind: 'bulk',
      baseIds: resourceIds,
      folderIds,
      name: selectionName(
        folderIds.length + resourceIds.length,
        resourceIds.length ? baseById.get(resourceIds[0])?.name : folderById.get(folderIds[0])?.name
      ),
    })
  }
  const dialogOpen =
    creating ||
    editing !== null ||
    deleting !== null ||
    tagsFor !== null ||
    confirm !== null ||
    renamingFolder !== null
  const selection = useResourceSelection({
    rowIds,
    onDelete: canEdit ? requestBulkDelete : undefined,
    keyboardBlocked: listRename.editingId !== null || dialogOpen,
  })

  const moveRows = (move: RowMove, target: string | null) => {
    const knowledgeBaseIds = move.resourceIds.filter(
      (id) => (baseById.get(id)?.folderId ?? null) !== target
    )
    const folderIds = move.folderIds.filter(
      (id) => (folderById.get(id)?.parentId ?? null) !== target
    )
    if (!knowledgeBaseIds.length && !folderIds.length) return
    if (knowledgeBaseIds.length + folderIds.length > MAX_KNOWLEDGE_BATCH_ITEMS) {
      toast.error(`Select ${MAX_KNOWLEDGE_BATCH_ITEMS} or fewer items to move at once`)
      return
    }
    bulkMove.mutate(
      { knowledgeBaseIds, folderIds, targetFolderId: target },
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
        : baseById.get(row.id)?.folderId
    },
    descendants,
    labelOf: (rowId) => {
      const row = parseRowId(rowId)
      return row.kind === 'folder'
        ? (folderById.get(row.id)?.name ?? 'Folder')
        : (baseById.get(row.id)?.name ?? 'Knowledge base')
    },
    onMove: moveRows,
    currentFolderId: folderId,
    bodyFolderId: searching ? undefined : folderId,
    onNavigate: (id, options) => setFolderId(id, options),
  })

  const handleCreateFolder = async () => {
    try {
      const folder = await createFolder.mutateAsync({
        workspaceId,
        resourceType: 'knowledge_base',
        name: nextFolderName(folders, folderId),
        parentId: folderId ?? undefined,
      })
      setSearch('')
      listRename.startRename(folderRowId(folder.id), folder.name)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Failed to create folder'))
    }
  }

  const baseHref = (id: string) =>
    platformHref(
      `${workspacePath(workspaceId, 'knowledge')}/${encodeURIComponent(id)}`,
      searchParams
    )
  const togglePin = (resourceType: 'knowledge_base' | 'folder', id: string, pinned: boolean) =>
    (pinned ? unpinItem : pinItem).mutate({ workspaceId, resourceType, resourceId: id })

  const selectionMove = (): MenuAction => {
    const { folderIds, resourceIds } = splitRowIds(selection.selected)
    return {
      id: 'move',
      label: selectionAction('Move', selection.selected.size, 'Move to'),
      icon: 'arrow-right',
      children: moveDestinations({
        folders,
        rootLabel: ROOT_LABEL,
        exclude: folderIds,
        descendants,
        onMove: (target) => moveRows({ folderIds, resourceIds }, target),
      }),
    }
  }
  const multiActions = (): MenuAction[] => [
    ...(canEdit ? [selectionMove()] : []),
    ...(selectionDeletable(selection.selected)
      ? [
          {
            id: 'delete',
            label: selectionAction('Delete', selection.selected.size),
            icon: 'trash' as const,
            destructive: true,
            separatorBefore: canEdit,
            onSelect: requestBulkDelete,
          },
        ]
      : []),
  ]

  const baseActions = (base: KnowledgeBaseData): MenuAction[] => {
    if (selection.selected.size > 1 && selection.selected.has(base.id)) return multiActions()
    const pinned = pinnedBases.has(base.id)
    return [
      pinAction(pinned, () => togglePin('knowledge_base', base.id, pinned)),
      openInNewTabAction(baseHref(base.id)),
      copyIdAction(base.id),
      ...(!access.isCapabilityAllowed('knowledge.export')
        ? []
        : [
            {
              id: 'export',
              label: 'Export',
              icon: 'I049' as const,
              onSelect: () => downloadKnowledgeBaseExport(base.id),
            },
          ]),
      {
        id: 'edit',
        label: 'Edit',
        icon: 'I036',
        disabled: !canEdit,
        onSelect: () => setEditing(base),
      },
      { id: 'tags', label: 'View tags', icon: 'tag', onSelect: () => setTagsFor(base.id) },
      ...(canEdit
        ? [
            {
              id: 'move',
              label: 'Move to',
              icon: 'arrow-right' as const,
              children: moveDestinations({
                folders,
                rootLabel: ROOT_LABEL,
                onMove: (target) => moveRows({ folderIds: [], resourceIds: [base.id] }, target),
              }),
            },
          ]
        : []),
      ...(!base.isSearchIndex || canDeleteBase(base)
        ? [
            {
              id: 'delete',
              label: 'Delete',
              icon: 'trash' as const,
              destructive: true,
              separatorBefore: true,
              disabled: !canEdit,
              onSelect: () => setDeleting(base),
            },
          ]
        : []),
    ]
  }

  const folderActions = (folder: ResourceFolder): MenuAction[] => {
    if (selection.selected.size > 1 && selection.selected.has(folderRowId(folder.id)))
      return multiActions()
    const pinned = pinnedFolders.has(folder.id)
    const holdsIndex = searchIndexFolders.has(folder.id)
    return [
      pinAction(pinned, () => togglePin('folder', folder.id, pinned)),
      openInNewTabAction(hrefFor(folder.id)),
      copyIdAction(folder.id),
      ...(canEdit
        ? [
            {
              id: 'rename',
              label: 'Rename',
              icon: 'I036' as const,
              onSelect: () => listRename.startRename(folderRowId(folder.id), folder.name),
            },
            {
              id: 'move',
              label: 'Move to',
              icon: 'arrow-right' as const,
              children: moveDestinations({
                folders,
                rootLabel: ROOT_LABEL,
                exclude: [folder.id],
                descendants,
                onMove: (target) => moveRows({ folderIds: [folder.id], resourceIds: [] }, target),
              }),
            },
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
              disabled: holdsIndex,
              disabledReason: holdsIndex ? SEARCH_INDEX_FOLDER : undefined,
              onSelect: () => setConfirm({ kind: 'folder', folder }),
            },
          ]
        : []),
    ]
  }

  const connectorsCell = (types: readonly string[] | undefined) =>
    types?.length ? (
      <Stack
        label='Connectors'
        items={types.map((type) => ({
          id: type,
          label: connectorDisplayName(type),
          content: <Icon providerId={type} label={connectorDisplayName(type)} />,
        }))}
      />
    ) : undefined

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
    const { base } = item
    const owner = memberById.get(base.userId)
    return {
      id: base.id,
      name: base.name,
      pinned: pinnedBases.has(base.id),
      href: baseHref(base.id),
      cells: {
        documents: (base.docCount ?? 0).toLocaleString(LOCALE),
        tokens: (base.tokenCount ?? 0).toLocaleString(LOCALE),
        connectors: connectorsCell(base.connectorTypes),
        created: formatRelativeTime(timeOf(base.createdAt), now),
        owner: owner && <OwnerCell name={owner.name} image={owner.image} />,
        updated: formatRelativeTime(timeOf(base.updatedAt), now),
        location: searching && folderLocation(folderById, base.folderId, ROOT_LABEL),
      },
    }
  })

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
  const hrefFor = (id: string | null) => folderHref(pathname, searchParams, id)

  usePageCommands(
    canEdit && !access.hidden
      ? [
          ...(canCreateBase
            ? [{ id: 'knowledge-new-base', label: 'New base', run: () => setCreating(true) }]
            : []),
          {
            id: 'knowledge-new-folder',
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
      label='Search knowledge bases'
      placeholder='Search knowledge bases…'
      value={filters.search}
      onValueChange={setSearch}
    />
  )
  const controls = (
    <>
      {filtered && (
        <Button iconLeft='I105' onClick={preferences.clearFilters}>
          Clear filters
        </Button>
      )}
      <FilterMenu
        label='Filter knowledge bases'
        filters={[
          {
            label: 'Connectors',
            choices: CONNECTOR_FILTERS,
            selected: filters.connector,
            onChange: (next) => preferences.setFilter('connector', next),
          },
          {
            label: 'Content',
            choices: CONTENT_FILTERS,
            selected: filters.content,
            onChange: (next) => preferences.setFilter('content', next),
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
        label='Sort knowledge bases'
        icon='I050'
        triggerSize='default'
        align='end'
        actions={sortActions({ columns: SORTS, sort, dir, onSort: preferences.setSort })}
      />
      {canEdit && (
        <Button
          iconLeft='I100'
          disabled={createFolder.isPending}
          onClick={() => void handleCreateFolder()}
        >
          New folder
        </Button>
      )}
      {canCreateBase && (
        <Button iconLeft='I074' onClick={() => setCreating(true)}>
          New base
        </Button>
      )}
    </>
  )

  const failedRead = [basesQuery, foldersQuery].find(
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
        message: 'Knowledge bases could not be loaded.',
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
          (!access.hidden && (basesQuery.isPending || !foldersResolved || !preferences.isReady))
        ? { status: 'pending' }
        : { status: 'ready' }
  /** The table holds its header and toolbar while its rows load, so pending replaces nothing. */
  const shownRead = read.status === 'pending' ? undefined : read

  const empty =
    searching || filtered
      ? 'No matching knowledge bases'
      : folderId
        ? 'This folder is empty'
        : 'No knowledge bases yet'

  const deletableSelection = selectionDeletable(selection.selected)

  const openFolderActions = canEdit && currentFolder && (
    <>
      <RecordButton label='Rename' icon='I036' onClick={() => setRenamingFolder(currentFolder)} />
      <RecordButton
        label='Delete'
        icon='trash'
        destructive
        disabled={searchIndexFolders.has(currentFolder.id)}
        disabledReason={searchIndexFolders.has(currentFolder.id) ? SEARCH_INDEX_FOLDER : undefined}
        onClick={() => setConfirm({ kind: 'folder', folder: currentFolder })}
      />
    </>
  )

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
          configKey='hideKnowledgeBaseTab'
          onRefresh={access.refresh}
        />
      ) : (
        <ResourceTable
          bounded
          label='Knowledge bases'
          columns={searching ? SEARCH_COLUMNS : COLUMNS}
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
            const base = baseById.get(parsed.id)
            return base ? baseActions(base) : []
          }}
          backgroundActions={
            canEdit
              ? [
                  {
                    id: 'new-folder',
                    label: 'New folder',
                    icon: 'I100',
                    disabled: createFolder.isPending,
                    onSelect: () => void handleCreateFolder(),
                  },
                  ...(canCreateBase
                    ? [
                        {
                          id: 'new-base',
                          label: 'New base',
                          icon: 'I074' as const,
                          onSelect: () => setCreating(true),
                        },
                      ]
                    : []),
                ]
              : undefined
          }
          selection={canEdit ? selection : undefined}
          bulkActions={
            canEdit
              ? [
                  selectionMove(),
                  {
                    id: 'delete',
                    label: 'Delete',
                    icon: 'trash',
                    destructive: true,
                    disabled: !deletableSelection || bulkMove.isPending || bulkDelete.isPending,
                    disabledReason: deletableSelection
                      ? undefined
                      : 'Only an admin can delete the workspace search index',
                    onSelect: requestBulkDelete,
                  },
                ]
              : undefined
          }
          bulkLimit={MAX_KNOWLEDGE_BATCH_ITEMS}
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
      <CreateBaseModal
        workspaceId={workspaceId}
        open={creating}
        onOpenChange={setCreating}
        folderId={folderId}
      />
      <EditBaseModal base={editing} onClose={() => setEditing(null)} />
      <DeleteBaseModal base={deleting} onClose={() => setDeleting(null)} />
      {tagsFor && (
        <BaseTagsModal
          open
          onOpenChange={(open) => {
            if (!open) setTagsFor(null)
          }}
          knowledgeBaseId={tagsFor}
          canEdit={canEdit}
        />
      )}
      <AlertDialog
        target={confirm}
        onClose={() => setConfirm(null)}
        title={(target) => (target.kind === 'folder' ? 'Delete folder' : 'Delete selected')}
        description={(target) =>
          target.kind === 'folder'
            ? `Are you sure you want to delete ${target.folder.name}? This also deletes the knowledge bases and folders inside it. You can restore them from Recently deleted in Settings.`
            : `Are you sure you want to delete ${target.name}? ${
                target.folderIds.length
                  ? 'This also deletes the knowledge bases and folders inside the selected folders. '
                  : ''
              }You can restore them from Recently deleted in Settings.`
        }
        confirmLabel='Delete'
        pendingLabel='Deleting…'
        onConfirm={async (target) => {
          if (target.kind === 'folder') {
            await deleteFolder.mutateAsync({
              workspaceId,
              resourceType: 'knowledge_base',
              id: target.folder.id,
            })
            if (folderId === target.folder.id)
              setFolderId(target.folder.parentId, { history: 'replace' })
            return
          }
          const result = await bulkDelete.mutateAsync({
            knowledgeBaseIds: target.baseIds,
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
          updateFolder.mutateAsync({
            workspaceId,
            resourceType: 'knowledge_base',
            id,
            updates: { name },
          })
        }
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
    <LiveWorkspacePage
      workspaceId={workspaceId}
      current='knowledge'
      read={shownRead}
      table={!access.hidden}
    >
      {listPage}
    </LiveWorkspacePage>
  )
}
