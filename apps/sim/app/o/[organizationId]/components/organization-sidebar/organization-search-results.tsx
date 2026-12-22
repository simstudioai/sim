'use client'

import { useState } from 'react'
import { Command } from 'cmdk'
import { useRouter } from 'next/navigation'
import { CHAT_SEARCH_QUERY_MAX_LENGTH } from '@/lib/api/contracts/mothership-chats'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  chatSearchHref,
  ChatSearchSnippet,
  useChatMatches,
} from '@/app/o/[organizationId]/components/organization-sidebar/components/chats-section/chat-search-results'
import { useOrganizationChats } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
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
  GROUP_HEADING_CLASSNAME,
  scoreSectionItems,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/utils'
import { useDebounce } from '@/hooks/use-debounce'
import { useSearchModalStore } from '@/stores/modals/search/store'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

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
  const { workspaces, isLoading } = useOrganizationWorkspaces(organizationId)
  const { chats, isLoading: loadingChats } = useOrganizationChats(
    organizationId,
    canSearchChats && !query
  )
  const { search, top, recent } = useChatMatches(
    organizationId,
    canSearchChats && query === debounced ? query : ''
  )
  const waiting = canSearchChats && (query ? search.isPending : loadingChats)
  const failed = canSearchChats && query && search.isError
  const matches = !canSearchChats
    ? []
    : query
      ? [...top, ...recent].map((match) => ({
          id: match.id,
          name: match.title ?? 'New chat',
          href: chatSearchHref(organizationId, match),
          snippet: match.snippet,
        }))
      : chats.map((chat) => ({ ...chat, snippet: undefined }))
  const workspaceResults = scoreSectionItems('workspaces', workspaces, (item) => item.name, query)
  const pageResults = scoreSectionItems('pages', pages, (item) => item.label, query)
  const feedback = failed
    ? 'Chat search failed. Try again.'
    : waiting
      ? 'Searching chats…'
      : undefined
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
      emptyMessage={feedback ?? (isLoading ? 'Searching…' : undefined)}
    >
      {feedback &&
        (workspaceResults.length > 0 || pageResults.length > 0 || matches.length > 0) && (
          <div role='status' className='px-2 py-1 text-small text-[var(--text-muted)]'>
            {feedback}
          </div>
        )}
      {matches.length > 0 && (
        <Command.Group heading='Chats' className={GROUP_HEADING_CLASSNAME}>
          {matches.slice(0, 8).map((chat) => (
            <MemoizedTaskItem
              key={chat.id}
              value={`chat-${chat.id}`}
              name={chat.name}
              onSelect={() => navigate(chat.href)}
            >
              {chat.snippet && <ChatSearchSnippet snippet={chat.snippet} />}
            </MemoizedTaskItem>
          ))}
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
    </SearchModal>
  )
}
