'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { Chip, chipVariants, cn, OverflowText } from '@sim/emcn'
import type { ChatSearchMatch } from '@/lib/api/contracts/mothership-chats'
import { organizationChatHref } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { SectionPlaceholder } from '@/app/workspace/[workspaceId]/components/section-placeholder'
import { ChatNavigationLink } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import { SIDEBAR_ITEM_GAP_CLASS } from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useOrganizationChatSearch } from '@/hooks/queries/mothership-chats'

const STATUS_ROW_CLASS = 'flex h-[30px] items-center px-2 text-[var(--text-muted)] text-small'

interface SnippetProps {
  snippet: NonNullable<ChatSearchMatch['snippet']>
}

/** The snippet as text, its matched words drawn in the body color against muted surroundings. */
export function ChatSearchSnippet({ snippet }: SnippetProps) {
  const parts: ReactNode[] = []
  let at = 0
  for (const [start, end] of snippet.highlights) {
    if (start < at) continue
    if (start > at) parts.push(snippet.text.slice(at, start))
    parts.push(
      <mark key={start} className='bg-transparent text-[var(--text-body)]'>
        {snippet.text.slice(start, end)}
      </mark>
    )
    at = end
  }
  if (at < snippet.text.length) parts.push(snippet.text.slice(at))
  return (
    <div className='line-clamp-2 text-caption break-words text-[var(--text-muted)]'>{parts}</div>
  )
}

/** Selects the rows arrow keys and the search input move focus between. */
export const CHAT_SEARCH_RESULT_SELECTOR = '[data-chat-search-result]'

/** Arrow keys move between results as in a menu; up from the first returns to the input. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>, onFocusInput: () => void) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(CHAT_SEARCH_RESULT_SELECTOR)]
  const index = rows.findIndex((row) => row === document.activeElement)
  if (index === -1) return
  event.preventDefault()
  if (event.key === 'ArrowUp' && index === 0) onFocusInput()
  else rows[event.key === 'ArrowDown' ? Math.min(index + 1, rows.length - 1) : index - 1]?.focus()
}

interface ChatSearchResultsProps {
  organizationId: string
  query: string
  pathname: string | null
  onFocusInput: () => void
}

export function ChatSearchResults({
  organizationId,
  query,
  pathname,
  onFocusInput,
}: ChatSearchResultsProps) {
  const search = useOrganizationChatSearch(organizationId, query)
  const matches = search.data?.pages.flatMap((page) => page.chats) ?? []

  if (search.isLoadingError) {
    return <SectionPlaceholder noun='results' failed onRetry={() => void search.refetch()} />
  }
  if (search.isPending) return <div className={STATUS_ROW_CLASS}>Searching…</div>
  if (matches.length === 0 && !search.hasNextPage) {
    return <div className={STATUS_ROW_CLASS}>No chats found</div>
  }

  function renderMatch(match: ChatSearchMatch) {
    const href = organizationChatHref(organizationId, match)
    const isCurrentRoute = pathname === href
    return (
      <ChatNavigationLink
        key={match.id}
        href={href}
        chatId={match.id}
        isCurrentRoute={isCurrentRoute}
        data-chat-search-result
        className={cn(
          chipVariants({ active: isCurrentRoute, fullWidth: true }),
          'h-auto min-h-[30px] flex-col items-stretch gap-0.5 py-1.5'
        )}
      >
        <OverflowText label={match.title ?? 'New chat'} className='text-[var(--text-body)]' />
        {match.snippet && <ChatSearchSnippet snippet={match.snippet} />}
      </ChatNavigationLink>
    )
  }

  return (
    <div
      className={cn(SIDEBAR_ITEM_GAP_CLASS, 'flex flex-col')}
      onKeyDown={(event) => moveFocus(event, onFocusInput)}
    >
      {matches.map(renderMatch)}
      {search.hasNextPage && (
        <Chip
          fullWidth
          className='text-small text-[var(--text-muted)]'
          disabled={search.isFetchingNextPage}
          onClick={() => void search.fetchNextPage()}
        >
          {search.isFetchingNextPage
            ? 'Loading…'
            : search.isFetchNextPageError
              ? 'Could not load more. Retry'
              : 'More results'}
        </Chip>
      )}
    </div>
  )
}
