'use client'

import { useState } from 'react'
import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import type { IconName } from '@sim/emcn/catalog/icon-geometry'
import { EmptyState } from '@sim/emcn/empty-state'
import { Icon } from '@sim/emcn/icon'
import { Menu } from '@sim/emcn/menu'
import { SearchField } from '@sim/emcn/search-field'
import { FailureNotice } from '@sim/emcn/status'
import { ControlBar } from '@sim/emcn-platform/control-bar'
import { getErrorMessage } from '@sim/utils/errors'
import { workspacePath } from '@/lib/navigation/paths'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import { SectionStack } from '@/app/(product)/_components/settings-parts/settings-parts'
import { ListEnd } from '@/app/(product)/_components/workspace/list-end/list-end'
import { sortActions } from '@/app/(product)/_components/workspace/resource-table/list-menus'
import {
  RECENTLY_DELETED_TYPES_BY_FILTER,
  type RecentlyDeletedItem,
  recentlyDeletedSortParams,
  recentlyDeletedUrlKeys,
  SEARCH_DEBOUNCE_MS,
  useDeletedItemsWorkspace,
  useRecentlyDeletedItems,
  useRestoreFolder,
  useRestoreKnowledgeBase,
  useRestoreTable,
  useRestoreWorkspaceFile,
  useRestoreWorkspaceFileFolder,
  useSearchFilterValue,
  useSettingsSearch,
  useUrlSort,
} from '@/app/(product)/_lib/data/recently-deleted'
import { useRestoreWorkflow } from '@/app/(product)/_lib/data/workflows/records'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { formatInstantDate } from '@/app/(product)/_lib/shared/time'

type DeletedItemsQuery = Omit<Parameters<typeof useRecentlyDeletedItems>[0], 'workspaceId'>
type DeletedType = Exclude<RecentlyDeletedItem['type'], 'chat'>

interface DeletedResource {
  id: string
  name: string
  type: DeletedType
  deletedAt: string
}

const SORT_COLUMNS = [
  { id: 'deleted', label: 'Deleted' },
  { id: 'name', label: 'Name' },
  { id: 'type', label: 'Type' },
] as const

const TYPE_LABEL: Record<DeletedType, string> = {
  workflow: 'Workflow',
  folder: 'Folder',
  workspace_folder: 'File folder',
  knowledge_folder: 'Knowledge folder',
  table_folder: 'Table folder',
  table: 'Table',
  knowledge: 'Knowledge base',
  file: 'File',
}

const TYPE_ICON: Record<DeletedType, IconName> = {
  workflow: 'I118',
  folder: 'I100',
  workspace_folder: 'I100',
  knowledge_folder: 'I100',
  table_folder: 'I100',
  table: 'I033',
  knowledge: 'I082',
  file: 'I015',
}

/**
 * Restore brings a workflow back without re-enabling its schedules, webhooks or chats: archive
 * overwrote their enabled state without recording it. Restoring anything that carries automations
 * says so, so re-enabling is a known step rather than a surprise.
 */
const PAUSED_AUTOMATION_TYPES = new Set<DeletedType>(['workflow', 'folder'])

/** Where a restored item lives now; a folder opens its list at that folder. */
function resourcePath(workspaceId: string, { type, id }: DeletedResource): string {
  const folder = (list: string) => workspacePath(workspaceId, `${list}?folderId=${id}`)
  switch (type) {
    case 'workflow':
      return workspacePath(workspaceId, `workflows/${id}`)
    case 'table':
      return workspacePath(workspaceId, `tables/${id}`)
    case 'knowledge':
      return workspacePath(workspaceId, `knowledge/${id}`)
    case 'file':
      return workspacePath(workspaceId, `files/${id}`)
    case 'folder':
      return folder('workflows')
    case 'workspace_folder':
      return folder('files')
    case 'knowledge_folder':
      return folder('knowledge')
    case 'table_folder':
      return folder('tables')
  }
}

/** Deleted chats belong to the organization and list under their own tab. */
function isWorkspaceResource(
  item: RecentlyDeletedItem
): item is RecentlyDeletedItem & { type: DeletedType } {
  return item.type !== 'chat'
}

interface RestoredEntry {
  resource: DeletedResource
  displayIndex: number
}

interface DeletedItemListProps {
  workspaceId: string
  /** The list's title: the workspace the control bar's filter picked. */
  workspaceName: string
  canRestore: boolean
  query: DeletedItemsQuery
}

/**
 * What was deleted in one workspace, searched and sorted on the server a page at a time. A
 * restored row stays in place, says so, and opens where it lives now.
 */
function DeletedItemList({ workspaceId, workspaceName, canRestore, query }: DeletedItemListProps) {
  const hrefFor = usePlatformHref()
  const [restoringIds, setRestoringIds] = useState<ReadonlySet<string>>(new Set())
  const [restored, setRestored] = useState<ReadonlyMap<string, RestoredEntry>>(new Map())

  const deleted = useRecentlyDeletedItems({ workspaceId, ...query })
  const restoreWorkflow = useRestoreWorkflow()
  const restoreFolder = useRestoreFolder()
  const restoreTable = useRestoreTable()
  const restoreKnowledgeBase = useRestoreKnowledgeBase()
  const restoreWorkspaceFile = useRestoreWorkspaceFile()
  const restoreWorkspaceFileFolder = useRestoreWorkspaceFileFolder()

  const fetched: DeletedResource[] = (deleted.data?.pages ?? []).flatMap((page) =>
    page.items.filter(isWorkspaceResource).map((item) => ({
      id: item.id,
      name: item.name,
      type: item.type,
      deletedAt: item.deletedAt,
    }))
  )
  const normalized = query.search?.toLowerCase()
  const listed = new Set(fetched.map((item) => item.id))
  /** Restored rows hold their place until the list refetches without them. */
  const items = [...restored.entries()]
    .filter(
      ([id, entry]) =>
        !listed.has(id) &&
        RECENTLY_DELETED_TYPES_BY_FILTER[query.filter].includes(entry.resource.type) &&
        (!normalized || entry.resource.name.toLowerCase().includes(normalized))
    )
    .map(([, entry]) => entry)
    .sort((left, right) => left.displayIndex - right.displayIndex)
    .reduce<DeletedResource[]>(
      (list, entry) => [
        ...list.slice(0, entry.displayIndex),
        entry.resource,
        ...list.slice(entry.displayIndex),
      ],
      fetched
    )

  const restore = async (resource: DeletedResource) => {
    const displayIndex = Math.max(
      0,
      items.findIndex((item) => item.id === resource.id)
    )
    setRestoringIds((previous) => new Set(previous).add(resource.id))
    try {
      switch (resource.type) {
        case 'workflow':
          await restoreWorkflow.mutateAsync({ workflowId: resource.id, workspaceId })
          break
        case 'folder':
          await restoreFolder.mutateAsync({ folderId: resource.id, workspaceId })
          break
        case 'table':
          await restoreTable.mutateAsync(resource.id)
          break
        case 'knowledge':
          await restoreKnowledgeBase.mutateAsync(resource.id)
          break
        case 'file':
          await restoreWorkspaceFile.mutateAsync({ workspaceId, fileId: resource.id })
          break
        case 'workspace_folder':
          await restoreWorkspaceFileFolder.mutateAsync({ workspaceId, folderId: resource.id })
          break
        case 'knowledge_folder':
          await restoreFolder.mutateAsync({
            folderId: resource.id,
            workspaceId,
            resourceType: 'knowledge_base',
          })
          break
        case 'table_folder':
          await restoreFolder.mutateAsync({
            folderId: resource.id,
            workspaceId,
            resourceType: 'table',
          })
          break
      }
      setRestored((previous) => new Map(previous).set(resource.id, { resource, displayIndex }))
    } catch {
      return
    } finally {
      setRestoringIds((previous) => {
        const next = new Set(previous)
        next.delete(resource.id)
        return next
      })
    }
  }

  if (deleted.error && !deleted.data)
    return (
      <FailureNotice
        message={getErrorMessage(deleted.error, 'Failed to load deleted items')}
        retrying={deleted.isFetching}
        onRetry={() => void deleted.refetch()}
      />
    )
  if (deleted.isLoading && items.length === 0) return null
  return (
    <>
      <SettingsList
        title={workspaceName}
        empty={query.search ? 'No matching items' : 'No deleted items yet'}
      >
        {items.map((resource) => {
          const isRestored = restored.has(resource.id)
          const leading = <Icon name={TYPE_ICON[resource.type]} />
          const detail = `${TYPE_LABEL[resource.type]} · Deleted ${formatInstantDate(resource.deletedAt)}${
            canRestore && isRestored
              ? PAUSED_AUTOMATION_TYPES.has(resource.type)
                ? ' · Restored · schedules and webhooks stay paused'
                : ' · Restored'
              : ''
          }`
          if (canRestore && isRestored && !restoringIds.has(resource.id))
            return (
              <ActivityRow
                key={resource.id}
                density='comfortable'
                leading={leading}
                title={resource.name}
                detail={detail}
                href={hrefFor(resourcePath(workspaceId, resource))}
              />
            )
          return (
            <ActivityRow
              key={resource.id}
              density='comfortable'
              readOnly
              leading={leading}
              title={resource.name}
              detail={detail}
              actions={
                !canRestore ? undefined : restoringIds.has(resource.id) ? (
                  <Button iconLeft='I055' disabled>
                    Restoring…
                  </Button>
                ) : (
                  <Button
                    iconLeft='I055'
                    disabled={deleted.isPlaceholderData}
                    onClick={() => void restore(resource)}
                  >
                    Restore
                  </Button>
                )
              }
            />
          )
        })}
      </SettingsList>
      {deleted.isFetchNextPageError ? (
        <FailureNotice
          message={getErrorMessage(deleted.error, 'Failed to load more deleted items')}
          retrying={deleted.isFetchingNextPage}
          onRetry={() => void deleted.fetchNextPage()}
        />
      ) : (
        <ListEnd
          hasMore={deleted.hasNextPage && !deleted.isFetchingNextPage && !deleted.isPlaceholderData}
          onLoadMore={() => void deleted.fetchNextPage()}
        />
      )}
    </>
  )
}

interface DeletedWorkspaceItemsProps {
  filter: Exclude<DeletedItemsQuery['filter'], 'chat'>
}

/**
 * One workspace's deleted resources of the tab's kind, the workspace picked in the control bar's
 * filter. There is no list across workspaces yet, so the filter always names one: All keeps the
 * workspace shown. The list remounts per workspace, so a restored row never shows in another.
 */
export function DeletedWorkspaceItems({ filter }: DeletedWorkspaceItemsProps) {
  const scope = useDeletedItemsWorkspace()
  const { sort, dir, onSort } = useUrlSort(recentlyDeletedSortParams, recentlyDeletedUrlKeys)
  const [searchTerm, setSearchTerm] = useSettingsSearch()
  const search = useSearchFilterValue(searchTerm, SEARCH_DEBOUNCE_MS).trim()
  const { workspace } = scope

  return (
    <SectionStack>
      <ControlBar
        search={
          <SearchField
            variant='quiet'
            label='Search deleted items'
            placeholder='Search deleted items…'
            value={searchTerm}
            onValueChange={setSearchTerm}
          />
        }
      >
        {scope.workspaces.length > 0 && (
          // One workspace at a time, as the read is per workspace: a value to pick, not a filter to clear.
          <Menu
            label='Workspace'
            icon='I025'
            triggerSize='default'
            options={scope.workspaces.map(({ id, name }) => ({ value: id, label: name }))}
            value={workspace?.id ?? ''}
            onValueChange={scope.select}
          />
        )}
        <Menu
          label='Sort deleted items'
          icon='I050'
          triggerSize='default'
          align='end'
          actions={sortActions({ columns: SORT_COLUMNS, sort, dir, onSort })}
        />
      </ControlBar>
      {scope.status === 'error' ? (
        <FailureNotice
          message={getErrorMessage(scope.error, 'Failed to load workspaces')}
          retrying={scope.retrying}
          onRetry={scope.retry}
        />
      ) : scope.status === 'pending' ? null : workspace ? (
        <DeletedItemList
          key={workspace.id}
          workspaceId={workspace.id}
          workspaceName={workspace.name}
          canRestore={scope.canRestore}
          query={{ filter, search, sortBy: sort, sortOrder: dir }}
        />
      ) : (
        <EmptyState title='No deleted items' />
      )}
    </SectionStack>
  )
}
