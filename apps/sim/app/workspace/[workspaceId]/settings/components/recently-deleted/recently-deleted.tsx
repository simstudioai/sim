'use client'

import { useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import {
  canMutateWorkspaceSettingsSection,
  workspaceRoleCapabilities,
} from '@/components/settings/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { ServedFolderResourceType } from '@/lib/api/contracts/folders'
import {
  RECENTLY_DELETED_TYPES_BY_FILTER,
  type RecentlyDeletedFilter,
} from '@/lib/api/contracts/recently-deleted'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { folderedResourceListHref } from '@/app/workspace/[workspaceId]/components/folders'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import {
  DeletedItemsList,
  type DeletedResource,
  type DeletedResourceType,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/deleted-items-list'
import {
  recentlyDeletedParsers,
  recentlyDeletedSortParams,
  recentlyDeletedUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/search-params'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useFolders, useRestoreFolder } from '@/hooks/queries/folders'
import { useRestoreKnowledgeBase } from '@/hooks/queries/kb/knowledge'
import { useRestoreMothershipChat } from '@/hooks/queries/mothership-chats'
import { useRecentlyDeletedItems } from '@/hooks/queries/recently-deleted'
import { useRestoreTable } from '@/hooks/queries/tables'
import { useRestoreWorkflow } from '@/hooks/queries/workflows'
import { useRestoreWorkspaceFileFolder } from '@/hooks/queries/workspace-file-folders'
import { useRestoreWorkspaceFile } from '@/hooks/queries/workspace-files'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'
import { useFolderStore } from '@/stores/folders/store'
import type { WorkflowFolder } from '@/stores/folders/types'

function getResourceHref(workspaceId: string, type: DeletedResourceType, id: string): string {
  const base = `/workspace/${workspaceId}`
  switch (type) {
    case 'workflow':
      return `${base}/w/${id}`
    case 'table':
      return `${base}/tables/${id}`
    case 'knowledge':
      return `${base}/knowledge/${id}`
    case 'file':
      return `${base}/files/${id}`
    case 'folder':
      return `${base}/w`
    case 'workspace_folder':
      return folderedResourceListHref('file', workspaceId, id)
    case 'knowledge_folder':
      return folderedResourceListHref('knowledge_base', workspaceId, id)
    case 'table_folder':
      return folderedResourceListHref('table', workspaceId, id)
    case 'chat':
      return `${base}/chat/${id}`
  }
}

interface RestoredResourceEntry {
  resource: DeletedResource
  displayIndex: number
}

/**
 * Folder trees served by the generic folders API, other than the workflow tree: the
 * `resourceType` each deleted-folder type is restored under.
 */
const FOLDERED_RESOURCE_TREES = [
  { type: 'knowledge_folder', resourceType: 'knowledge_base' },
  { type: 'table_folder', resourceType: 'table' },
] as const satisfies readonly {
  type: DeletedResourceType
  resourceType: ServedFolderResourceType
}[]

function matchesActiveTab(resource: DeletedResource, activeTab: RecentlyDeletedFilter): boolean {
  return RECENTLY_DELETED_TYPES_BY_FILTER[activeTab].includes(resource.type)
}

export function RecentlyDeleted() {
  const params = useParams()
  const router = useRouter()
  const workspaceId = params?.workspaceId as string
  const workspacePermissions = useUserPermissionsContext()
  const canEdit = canMutateWorkspaceSettingsSection(
    'recently-deleted',
    workspaceRoleCapabilities(workspacePermissions)
  )
  const { editPausedReason } = workspacePermissions
  const [{ tab: activeTab }, setRecentlyDeletedFilters] = useQueryStates(
    recentlyDeletedParsers,
    recentlyDeletedUrlKeys
  )

  const {
    sort: sortColumn,
    dir: sortDirection,
    activeSort,
    onSort,
    onClear,
  } = useUrlSort(recentlyDeletedSortParams, recentlyDeletedUrlKeys)

  /**
   * The input is controlled directly by the instant nuqs value; only the URL
   * write is debounced. The list is searched on the server, so the query reads
   * a debounced copy rather than refetching on every keystroke.
   */
  const [urlSearchTerm, setSearchTerm] = useSettingsSearch()
  const debouncedSearch = useSearchFilterValue(urlSearchTerm, SEARCH_DEBOUNCE_MS).trim()

  const [restoringIds, setRestoringIds] = useState<Set<string>>(new Set())
  const [restoredItems, setRestoredItems] = useState<Map<string, RestoredResourceEntry>>(new Map())

  const deletedQuery = useRecentlyDeletedItems({
    workspaceId,
    filter: activeTab,
    search: debouncedSearch,
    sortBy: sortColumn,
    sortOrder: sortDirection,
  })
  const activeFoldersQuery = useFolders(workspaceId, {
    enabled: activeTab === 'all' || activeTab === 'folder',
  })

  const restoreWorkflow = useRestoreWorkflow()
  const restoreFolder = useRestoreFolder()
  const restoreTable = useRestoreTable()
  const restoreKnowledgeBase = useRestoreKnowledgeBase()
  const restoreWorkspaceFile = useRestoreWorkspaceFile()
  const restoreWorkspaceFileFolder = useRestoreWorkspaceFileFolder()
  const restoreChat = useRestoreMothershipChat(workspaceId)

  const {
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    isLoading,
    isPlaceholderData,
    error,
  } = deletedQuery
  const loadBlocked = isBlockingQueryError(deletedQuery)

  const filtered = useMemo(() => {
    const items: DeletedResource[] = (deletedQuery.data?.pages ?? []).flatMap((page) =>
      page.items.map((item) => ({
        id: item.id,
        name: item.name,
        type: item.type,
        deletedAt: new Date(item.deletedAt),
        parentId: item.parentId,
      }))
    )

    const normalized = debouncedSearch.toLowerCase()
    const itemIds = new Set(items.map((item) => item.id))
    for (const [id, entry] of restoredItems) {
      if (itemIds.has(id)) continue
      if (!matchesActiveTab(entry.resource, activeTab)) continue
      if (normalized && !entry.resource.name.toLowerCase().includes(normalized)) {
        continue
      }
      items.splice(Math.min(entry.displayIndex, items.length), 0, entry.resource)
    }

    return items
  }, [deletedQuery.data, debouncedSearch, activeTab, restoredItems])

  const showNoResults = debouncedSearch !== '' && filtered.length === 0
  const restoredIdSet = useMemo(() => new Set(restoredItems.keys()), [restoredItems])

  function handleView(resource: DeletedResource) {
    if (resource.type === 'folder') {
      const setExpanded = useFolderStore.getState().setExpanded
      const byId = new Map<string, WorkflowFolder>()
      for (const folder of activeFoldersQuery.data ?? []) byId.set(folder.id, folder)
      setExpanded(resource.id, true)
      const seen = new Set<string>([resource.id])
      let current = resource.parentId ? byId.get(resource.parentId) : undefined
      while (current && !seen.has(current.id)) {
        seen.add(current.id)
        setExpanded(current.id, true)
        current = current.parentId ? byId.get(current.parentId) : undefined
      }
    }
    const href = getResourceHref(workspaceId, resource.type, resource.id)
    router.push(href)
  }

  async function handleRestore(resource: DeletedResource) {
    const displayIndex = Math.max(
      0,
      filtered.findIndex((item) => item.id === resource.id)
    )
    setRestoringIds((prev) => new Set(prev).add(resource.id))
    /** Table, file and file-folder restores toast their own failures; the rest report here. */
    const reportFailure = {
      onError: (error: unknown) => toastError(`Couldn't restore ${resource.name}`, error),
    }

    try {
      switch (resource.type) {
        case 'workflow':
          await restoreWorkflow.mutateAsync({ workflowId: resource.id, workspaceId }, reportFailure)
          break
        case 'folder':
          await restoreFolder.mutateAsync({ folderId: resource.id, workspaceId }, reportFailure)
          break
        case 'table':
          await restoreTable.mutateAsync(resource.id)
          break
        case 'knowledge':
          await restoreKnowledgeBase.mutateAsync(resource.id, reportFailure)
          break
        case 'file':
          await restoreWorkspaceFile.mutateAsync({
            workspaceId,
            fileId: resource.id,
          })
          break
        case 'workspace_folder':
          await restoreWorkspaceFileFolder.mutateAsync({
            workspaceId,
            folderId: resource.id,
          })
          break
        case 'knowledge_folder':
        case 'table_folder': {
          const tree = FOLDERED_RESOURCE_TREES.find((entry) => entry.type === resource.type)
          if (!tree) break
          await restoreFolder.mutateAsync(
            { folderId: resource.id, workspaceId, resourceType: tree.resourceType },
            reportFailure
          )
          break
        }
        case 'chat':
          await restoreChat.mutateAsync(resource.id, reportFailure)
          break
      }

      setRestoredItems((prev) => new Map(prev).set(resource.id, { resource, displayIndex }))
    } catch {
      return
    } finally {
      setRestoringIds((prev) => {
        const next = new Set(prev)
        next.delete(resource.id)
        return next
      })
    }
  }

  return (
    <DeletedItemsList
      search={{
        value: urlSearchTerm,
        onChange: setSearchTerm,
        placeholder: 'Search deleted items…',
      }}
      sort={{ active: activeSort, onSort, onClear }}
      tabs={{ value: activeTab, onChange: (tab) => setRecentlyDeletedFilters({ tab }) }}
      items={filtered}
      isLoading={isLoading}
      isPlaceholderData={isPlaceholderData}
      loadError={isFetchNextPageError && !loadBlocked ? null : error}
      loadBlocked={loadBlocked}
      isRetrying={deletedQuery.isFetching}
      onRetry={() => void deletedQuery.refetch()}
      showNoResults={showNoResults}
      pagination={{
        hasNextPage: hasNextPage && !isPlaceholderData,
        isFetchingNextPage,
        isFetchNextPageError,
        error,
        fetchNextPage,
      }}
      restoringIds={restoringIds}
      restoredIds={restoredIdSet}
      // Chats are per-user (the archived list and restore are scoped to the viewer's own rows),
      // so chat restore skips the workspace edit gate — mirroring that any member can delete
      // their own chats.
      canRestore={(resource) => resource.type === 'chat' || canEdit}
      restorePausedReason={(resource) => (resource.type === 'chat' ? undefined : editPausedReason)}
      onRestore={(resource) => void handleRestore(resource)}
      onView={handleView}
    />
  )
}
