'use client'

import { useMemo, useState } from 'react'
import { toast } from '@sim/emcn'
import { compareStrings } from '@sim/utils/string'
import { useRouter } from 'next/navigation'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  DeletedItemsList,
  type DeletedResource,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/deleted-items-list'
import {
  recentlyDeletedSortParams,
  recentlyDeletedUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/search-params'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import {
  useOrganizationMothershipChats,
  useRestoreMothershipChat,
} from '@/hooks/queries/mothership-chats'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'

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
  const chats = loadBlocked ? undefined : chatsQuery.data
  const restoreChat = useRestoreMothershipChat({ organizationId })
  const [restoringIds, setRestoringIds] = useState<ReadonlySet<string>>(new Set())
  const [restored, setRestored] = useState<ReadonlyMap<string, DeletedResource>>(new Map())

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

  /** Awaited per item: callbacks passed to `mutate` fire only for the latest call. */
  const handleRestore = async (resource: DeletedResource) => {
    setRestoringIds((prev) => new Set(prev).add(resource.id))
    try {
      await restoreChat.mutateAsync(resource.id)
      setRestored((prev) => new Map(prev).set(resource.id, resource))
    } catch (restoreError) {
      toast.error("Couldn't restore chat", {
        description: getUserFacingErrorMessage(restoreError, ''),
      })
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
      restoredIds={new Set(restored.keys())}
      canRestore={() => true}
      onRestore={(resource) => void handleRestore(resource)}
      onView={(resource) => router.push(organizationRoutes(organizationId).chat(resource.id))}
    />
  )
}
