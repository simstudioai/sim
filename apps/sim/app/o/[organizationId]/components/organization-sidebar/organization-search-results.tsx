'use client'

import { useState } from 'react'
import { Command } from 'cmdk'
import { useRouter } from 'next/navigation'
import { CHAT_SEARCH_QUERY_MAX_LENGTH } from '@/lib/api/contracts/mothership-chats'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { ChatSearchSnippet } from '@/app/o/[organizationId]/components/organization-sidebar/components/chats-section/chat-search-results'
import {
  organizationChatHref,
  useOrganizationChats,
} from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { useOrganizationWorkspaces } from '@/app/o/[organizationId]/components/organization-sidebar/hooks/use-organization-workspaces'
import {
  SearchModal,
  type SidebarNavItemData,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import {
  MemoizedPageItem,
  MemoizedTaskItem,
  MemoizedWorkspaceItem,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/components/command-items'
import {
  COMMAND_ITEM_CLASSNAME,
  GROUP_HEADING_CLASSNAME,
  scoreSectionItems,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/utils'
import { useOrganizationChatSearch } from '@/hooks/queries/mothership-chats'
import { useDebounce } from '@/hooks/use-debounce'
import { useSearchModalStore } from '@/stores/modals/search/store'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const RECENT_CHAT_LIMIT = 8

interface OrganizationSearchResultsProps {
  organizationId: string
  canSearchChats: boolean
  pages: SidebarNavItemData[]
}

/** Supply the shared command palette only with destinations available from this organization. */
export function OrganizationSearchResults({
  organizationId,
  canSearchChats,
  pages,
}: OrganizationSearchResultsProps) {
  const router = useRouter()
  const setOpen = useSearchModalStore((state) => state.setOpen)
  const [value, setValue] = useState('')
  const query = value.trim()
  const debounced = useDebounce(query, SEARCH_DEBOUNCE_MS)
  const {
    workspaces,
    isLoading,
    isFailed: workspacesFailed,
    refetch: refetchWorkspaces,
  } = useOrganizationWorkspaces(organizationId)
  const {
    chats,
    isLoading: loadingChats,
    isFailed: recentFailed,
    refetch: refetchRecent,
  } = useOrganizationChats(organizationId, canSearchChats && !query)
  /** Blank while typing, so Enter never opens a match for an earlier query. */
  const search = useOrganizationChatSearch(
    organizationId,
    canSearchChats && query === debounced ? query : ''
  )
  const waiting = canSearchChats && (query ? search.isPending : loadingChats)
  const hasMoreChats = canSearchChats && Boolean(query) && search.hasNextPage
  const chatsFailed = canSearchChats && (query ? search.isLoadingError : recentFailed)
  const results = search.data?.pages.flatMap((page) => page.chats) ?? []
  /** Stays after the last page: the palette jumps to its top when the selected row unmounts. */
  const showMoreRow = hasMoreChats || (search.data?.pages.length ?? 0) > 1
  const matches = !canSearchChats
    ? []
    : query
      ? results.map((match) => ({
          id: match.id,
          name: match.title ?? 'New chat',
          href: organizationChatHref(organizationId, match),
          snippet: match.snippet,
        }))
      : chats.slice(0, RECENT_CHAT_LIMIT).map((chat) => ({ ...chat, snippet: undefined }))
  const workspaceResults = scoreSectionItems('workspaces', workspaces, (item) => item.name, query)
  const pageResults = scoreSectionItems('pages', pages, (item) => item.label, query)
  const navigate = (href: string) => {
    setOpen(false)
    useSettingsDirtyStore.getState().requestLeave(() => router.push(href))
  }
  return (
    <SearchModal
      open
      onOpenChange={setOpen}
      search={value}
      onSearchChange={(text) => setValue(text.slice(0, CHAT_SEARCH_QUERY_MAX_LENGTH))}
      selectionKey={`${query}:${matches[0]?.id ?? ''}`}
      emptyMessage={waiting ? 'Searching chats…' : isLoading ? 'Searching…' : undefined}
    >
      {waiting &&
        (workspaceResults.length > 0 ||
          pageResults.length > 0 ||
          matches.length > 0 ||
          showMoreRow) && (
          <div role='status' className='px-2 py-1 text-small text-[var(--text-muted)]'>
            Searching chats…
          </div>
        )}
      {(matches.length > 0 || showMoreRow) && (
        <Command.Group heading='Chats' className={GROUP_HEADING_CLASSNAME}>
          {matches.map((chat) => (
            <MemoizedTaskItem
              key={chat.id}
              value={`chat-${chat.id}`}
              name={chat.name}
              onSelect={() => navigate(chat.href)}
            >
              {chat.snippet && <ChatSearchSnippet snippet={chat.snippet} />}
            </MemoizedTaskItem>
          ))}
          {showMoreRow && (
            <Command.Item
              className={COMMAND_ITEM_CLASSNAME}
              value='more-chats'
              onSelect={() => {
                if (hasMoreChats && !search.isFetchingNextPage) void search.fetchNextPage()
              }}
            >
              {search.isFetchingNextPage
                ? 'Loading…'
                : search.isFetchNextPageError
                  ? 'Could not load more. Retry'
                  : hasMoreChats
                    ? 'More chats'
                    : 'No more chats'}
            </Command.Item>
          )}
        </Command.Group>
      )}
      {workspaceResults.length > 0 && (
        <Command.Group heading='Workspaces' className={GROUP_HEADING_CLASSNAME}>
          {workspaceResults.map(({ item }) => (
            <MemoizedWorkspaceItem
              key={item.id}
              value={`workspace-${item.id}`}
              name={item.name}
              logoUrl={item.logoUrl}
              onSelect={() => navigate(`/workspace/${item.id}`)}
            />
          ))}
        </Command.Group>
      )}
      {pageResults.length > 0 && (
        <Command.Group heading='Pages' className={GROUP_HEADING_CLASSNAME}>
          {pageResults.map(
            ({ item }) =>
              item.href && (
                <MemoizedPageItem
                  key={item.id}
                  value={`page-${item.id}`}
                  name={item.label}
                  icon={item.icon}
                  onSelect={() => item.href && navigate(item.href)}
                />
              )
          )}
        </Command.Group>
      )}
      {(workspacesFailed || chatsFailed) && (
        <Command.Item
          className={COMMAND_ITEM_CLASSNAME}
          value='retry'
          onSelect={() => {
            if (workspacesFailed) void refetchWorkspaces()
            if (chatsFailed) void (query ? search.refetch() : refetchRecent())
          }}
        >
          Could not load all results. Retry
        </Command.Item>
      )}
    </SearchModal>
  )
}
