'use client'

import { useMemo } from 'react'
import { compareStrings } from '@sim/utils/string'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { toastError } from '@/lib/api/client/error-toast'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import { MEETING_SEARCH_MAX_LENGTH } from '@/lib/meetings/constants'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { organizationChatHref } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import {
  DeletedItemsList,
  type DeletedResource,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/deleted-items-list'
import {
  organizationRecentlyDeletedParsers,
  type OrganizationRecentlyDeletedTab,
  recentlyDeletedSortParams,
  recentlyDeletedUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/search-params'
import { useRestoreTracking } from '@/app/workspace/[workspaceId]/settings/components/recently-deleted/use-restore-tracking'
import { useSettingsSearch } from '@/app/workspace/[workspaceId]/settings/components/use-settings-search'
import { useMeetings, useRestoreMeeting } from '@/hooks/queries/meetings'
import {
  useOrganizationMothershipChats,
  useRestoreMothershipChat,
} from '@/hooks/queries/mothership-chats'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'

type OrganizationDeletedItem = DeletedResource<'chat' | 'meeting'>

interface RestoredItem extends OrganizationDeletedItem {
  mode?: string
}

const TABS: { value: OrganizationRecentlyDeletedTab; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'chat', label: 'Chats' },
  { value: 'meeting', label: 'Meetings' },
]

const NOUN: Record<OrganizationRecentlyDeletedTab, string> = {
  all: 'items',
  chat: 'chats',
  meeting: 'meetings',
}

interface OrganizationRecentlyDeletedProps {
  organizationId: string
  /** Whether the viewer has meetings; without them the page lists only chats, with no tabs. */
  meetingsAvailable: boolean
}

/**
 * The viewer's deleted chats and meetings, on the same Recently deleted page as a workspace's:
 * search, sort, type tabs, Restore, then View. Chats arrive at once and are searched by name here;
 * meetings page in as the list scrolls and are searched by title or summary on the server.
 */
export function OrganizationRecentlyDeleted({
  organizationId,
  meetingsAvailable,
}: OrganizationRecentlyDeletedProps) {
  const router = useRouter()
  const [search, setSearch] = useSettingsSearch()
  const { sort, dir, activeSort, onSort, onClear } = useUrlSort(
    recentlyDeletedSortParams,
    recentlyDeletedUrlKeys
  )
  const [{ tab: urlTab }, setFilters] = useQueryStates(
    organizationRecentlyDeletedParsers,
    recentlyDeletedUrlKeys
  )
  const tab: OrganizationRecentlyDeletedTab = meetingsAvailable ? urlTab : 'chat'
  const showChats = tab !== 'meeting'
  const showMeetings = tab !== 'chat'

  const searchTerm = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const chatsQuery = useOrganizationMothershipChats(organizationId, 'archived', {
    enabled: showChats,
  })
  // The meetings list refuses a longer search; past the cap no title or summary could match anyway.
  const meetingsQuery = useMeetings(
    organizationId,
    'deleted',
    searchTerm.slice(0, MEETING_SEARCH_MAX_LENGTH),
    {
      enabled: showMeetings,
    }
  )
  const shownQueries = [
    ...(showChats ? [chatsQuery] : []),
    ...(showMeetings ? [meetingsQuery] : []),
  ]
  const loadBlocked = shownQueries.every((query) => isBlockingQueryError(query))
  /** A failed later page of meetings is reported at the list's end instead. */
  const loadError =
    (showChats && chatsQuery.error) ||
    (showMeetings && !meetingsQuery.isFetchNextPageError && meetingsQuery.error) ||
    null
  const chats = showChats ? readableData(chatsQuery) : undefined
  const meetingPages = showMeetings ? readableData(meetingsQuery)?.pages : undefined

  const restoreChat = useRestoreMothershipChat({ organizationId })
  const restoreMeeting = useRestoreMeeting(organizationId)
  const { restoringIds, restored, restoredIds, track } = useRestoreTracking<RestoredItem>()
  /** Which Home mode opens each chat; a restored chat keeps the mode it had in this list. */
  const modeById = new Map<string, string | undefined>([
    ...(chats ?? []).map((chat) => [chat.id, chat.mode] as const),
    ...[...restored].map(([id, item]) => [id, item.mode] as const),
  ])

  const items = useMemo(() => {
    const term = searchTerm.toLowerCase()
    const deleted: OrganizationDeletedItem[] = [
      ...(chats ?? [])
        .filter((chat) => chat.name.toLowerCase().includes(term))
        .map((chat) => ({
          id: chat.id,
          name: chat.name,
          type: 'chat' as const,
          deletedAt: chat.deletedAt ?? undefined,
          parentId: null,
        })),
      ...(meetingPages ?? []).flatMap((page) =>
        page.meetings.map((meeting) => ({
          id: meeting.id,
          name: meeting.title,
          type: 'meeting' as const,
          deletedAt: meeting.deletedAt ? new Date(meeting.deletedAt) : undefined,
          parentId: null,
        }))
      ),
    ]
    const ids = new Set(deleted.map((item) => item.id))
    for (const [id, item] of restored) {
      const shown = item.type === 'chat' ? showChats : showMeetings
      if (shown && !ids.has(id) && item.name.toLowerCase().includes(term)) deleted.push(item)
    }
    const direction = dir === 'asc' ? 1 : -1
    return deleted.sort(
      (a, b) =>
        direction *
          (sort === 'name'
            ? compareStrings(a.name, b.name)
            : sort === 'type'
              ? compareStrings(a.type, b.type)
              : (a.deletedAt?.getTime() ?? 0) - (b.deletedAt?.getTime() ?? 0)) ||
        compareStrings(a.id, b.id)
    )
  }, [chats, meetingPages, restored, searchTerm, sort, dir, showChats, showMeetings])

  return (
    <DeletedItemsList
      search={{ value: search, onChange: setSearch, placeholder: `Search deleted ${NOUN[tab]}…` }}
      sort={{ active: activeSort, onSort, onClear }}
      tabs={
        meetingsAvailable
          ? { options: TABS, value: tab, onChange: (next) => void setFilters({ tab: next }) }
          : undefined
      }
      items={items}
      noun={NOUN[tab]}
      isLoading={shownQueries.some((query) => query.isLoading)}
      loadError={loadError}
      loadBlocked={loadBlocked}
      isRetrying={shownQueries.some((query) => query.isFetching)}
      onRetry={() => {
        if (showChats && chatsQuery.error) void chatsQuery.refetch()
        if (showMeetings && meetingsQuery.error) void meetingsQuery.refetch()
      }}
      showNoResults={searchTerm !== '' && items.length === 0}
      pagination={
        showMeetings
          ? {
              hasNextPage: meetingsQuery.hasNextPage,
              isFetchingNextPage: meetingsQuery.isFetchingNextPage,
              isFetchNextPageError: meetingsQuery.isFetchNextPageError,
              error: meetingsQuery.error,
              fetchNextPage: meetingsQuery.fetchNextPage,
            }
          : undefined
      }
      restoringIds={restoringIds}
      restoredIds={restoredIds}
      onRestore={(item) =>
        void track(
          item.id,
          { ...item, mode: modeById.get(item.id) },
          () =>
            item.type === 'meeting'
              ? restoreMeeting.mutateAsync(item.id)
              : restoreChat.mutateAsync(item.id),
          (error) => toastError(`Couldn't restore ${item.type}`, error)
        )
      }
      onView={(item) =>
        router.push(
          item.type === 'meeting'
            ? organizationRoutes(organizationId).meeting(item.id)
            : organizationChatHref(organizationId, { id: item.id, mode: modeById.get(item.id) })
        )
      }
    />
  )
}
