'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { Chip, chipVariants, cn, EmptyLine, OverflowText, Spinner } from '@sim/emcn'
import type { ChatSearchMatch } from '@/lib/api/contracts/mothership-chats'
import { organizationChatHref } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { SectionFailure } from '@/app/workspace/[workspaceId]/components/section-placeholder'
import { ChatNavigationLink } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import { SIDEBAR_ITEM_GAP_CLASS } from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useOrganizationChatSearch } from '@/hooks/queries/mothership-chats'

const STATUS_ROW_CLASS = 'flex h-7.5 items-center px-2 text-sm text-[var(--text-muted)]'

interface SnippetProps {
  snippet: NonNullable<ChatSearchMatch['snippet']>
}

/** The snippet as text, its matched words drawn in the body color against muted surroundings. */
export function ChatSearchSnippet({ snippet }: SnippetProps) {
  const parts: ReactNode[] = []
  let at = 0
  for (const [start, end] of snippet.highlights) {
    if (end <= at) continue
    const from = Math.max(start, at)
    if (from > at) parts.push(snippet.text.slice(at, from))
    parts.push(
      <mark key={from} className='bg-transparent text-[var(--text-primary)]'>
        {snippet.text.slice(from, end)}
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

  if (search.isError && matches.length === 0) {
    return (
      <SectionFailure
        reason="Couldn't search chats"
        retrying={search.isFetching}
        onRetry={() => void search.refetch()}
      />
    )
  }
  if (search.isPending) {
    return (
      <div role='status' className={STATUS_ROW_CLASS}>
        <Spinner />
        <span className='sr-only'>Loading</span>
      </div>
    )
  }
  if (matches.length === 0 && !search.hasNextPage) {
    return <EmptyLine inset='row'>No matching chats</EmptyLine>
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
          'h-auto min-h-7.5 flex-col items-stretch gap-0.5 py-1.5'
        )}
      >
        <OverflowText label={match.title ?? 'New chat'} className='text-[var(--text-primary)]' />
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
          className='text-[var(--text-muted)]'
          disabled={search.isFetchingNextPage}
          onClick={() => void search.fetchNextPage()}
        >
          {search.isFetchingNextPage ? (
            <span role='status'>
              <Spinner />
              <span className='sr-only'>Loading</span>
            </span>
          ) : search.isFetchNextPageError ? (
            "Couldn't load chats. Try again"
          ) : (
            'More results'
          )}
        </Chip>
      )}
    </div>
  )
}
