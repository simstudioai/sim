'use client'

import { useMemo } from 'react'
import { compareStrings } from '@sim/utils/string'
import { useRouter } from 'next/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { organizationChatHref } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import {
  DeletedItemsList,
  type DeletedResource,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/deleted-items-list'
import {
  recentlyDeletedSortParams,
  recentlyDeletedUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/search-params'
import { useRestoreTracking } from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/use-restore-tracking'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useOrganizationMothershipChats,
  useRestoreMothershipChat,
} from '@/hooks/queries/mothership-chats'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'

interface RestoredChat extends DeletedResource {
  mode?: string
}

interface OrganizationRecentlyDeletedProps {
  organizationId: string
}

/**
 * The organization's deleted chats, on the same Recently deleted page as a workspace's: search,
 * sort, Restore, then View. Only chats are deleted at the organization level, so it has no type
 * tabs, and the whole list arrives at once, so it has no Load more.
 */
export function OrganizationRecentlyDeleted({ organizationId }: OrganizationRecentlyDeletedProps) {
  const router = useRouter()
  const [search, setSearch] = useSettingsSearch()
  const { sort, dir, activeSort, onSort, onClear } = useUrlSort(
    recentlyDeletedSortParams,
    recentlyDeletedUrlKeys
  )
  const chatsQuery = useOrganizationMothershipChats(organizationId, 'archived')
  const { isLoading, error, isFetching, refetch } = chatsQuery
  const loadBlocked = isBlockingQueryError(chatsQuery)
  const chats = readableData(chatsQuery)
  const restoreChat = useRestoreMothershipChat({ organizationId })
  const { restoringIds, restored, restoredIds, track } = useRestoreTracking<RestoredChat>()
  /** Which Home mode opens each chat; a restored chat keeps the mode it had in this list. */
  const modeById = new Map<string, string | undefined>([
    ...(chats ?? []).map((chat) => [chat.id, chat.mode] as const),
    ...[...restored].map(([id, chat]) => [id, chat.mode] as const),
  ])

  const searchTerm = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim().toLowerCase()
  const items = useMemo(() => {
    const deleted: DeletedResource[] = (chats ?? []).map((chat) => ({
      id: chat.id,
      name: chat.name,
      type: 'chat',
      deletedAt: chat.deletedAt ?? undefined,
      parentId: null,
    }))
    const ids = new Set(deleted.map((item) => item.id))
    for (const [id, resource] of restored) if (!ids.has(id)) deleted.push(resource)
    const direction = dir === 'asc' ? 1 : -1
    return deleted
      .filter((item) => item.name.toLowerCase().includes(searchTerm))
      .sort(
        (a, b) =>
          direction *
            (sort === 'name'
              ? compareStrings(a.name, b.name)
              : (a.deletedAt?.getTime() ?? 0) - (b.deletedAt?.getTime() ?? 0)) ||
          compareStrings(a.id, b.id)
      )
  }, [chats, restored, searchTerm, sort, dir])

  return (
    <DeletedItemsList
      search={{ value: search, onChange: setSearch, placeholder: 'Search deleted chats…' }}
      sort={{ active: activeSort, onSort, onClear }}
      items={items}
      noun='chats'
      isLoading={isLoading}
      loadError={error}
      loadBlocked={loadBlocked}
      isRetrying={isFetching}
      onRetry={() => void refetch()}
      showNoResults={searchTerm !== '' && items.length === 0 && (chats?.length ?? 0) > 0}
      restoringIds={restoringIds}
      restoredIds={restoredIds}
      onRestore={(resource) =>
        void track(
          resource.id,
          { ...resource, mode: modeById.get(resource.id) },
          () => restoreChat.mutateAsync(resource.id),
          (error) => toastError("Couldn't restore chat", error)
        )
      }
      onView={(resource) =>
        router.push(
          organizationChatHref(organizationId, { id: resource.id, mode: modeById.get(resource.id) })
        )
      }
    />
  )
}
