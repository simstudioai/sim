'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { Chip, chipVariants, cn, OverflowText } from '@sim/emcn'
import type { ChatSearchMatch } from '@/lib/api/contracts/mothership-chats'
import { organizationRoutes } from '@/lib/navigation/paths'
import { ChatNavigationLink } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import { SIDEBAR_ITEM_GAP_CLASS } from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'
import { useOrganizationChatSearch } from '@/hooks/queries/mothership-chats'

const STATUS_ROW_CLASS = 'flex h-[30px] items-center px-2 text-[var(--text-muted)] text-small'

/** Where a match opens: Assistant chats in Search, the rest in Chat, as the chat list links them. */
export function chatSearchHref(
  organizationId: string,
  match: Pick<ChatSearchMatch, 'id' | 'mode'>
) {
  return match.mode === 'assistant'
    ? organizationRoutes(organizationId).searchChat(match.id)
    : organizationRoutes(organizationId).chat(match.id)
}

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

export function useChatMatches(organizationId: string, query: string) {
  const search = useOrganizationChatSearch(organizationId, query)
  const top = search.data?.pages[0]?.topMatches ?? []
  const topIds = new Set(top.map((chat) => chat.id))
  const recent =
    search.data?.pages.flatMap((page) => page.chats.filter((chat) => !topIds.has(chat.id))) ?? []
  return { search, top, recent }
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
  const { search, top, recent } = useChatMatches(organizationId, query)
  const hasMatches = top.length > 0 || recent.length > 0

  if (search.isError && !hasMatches) {
    return <div className={STATUS_ROW_CLASS}>Search failed. Try again.</div>
  }
  if (search.isPending) return <div className={STATUS_ROW_CLASS}>Searching…</div>
  if (!hasMatches && !search.hasNextPage) {
    return <div className={STATUS_ROW_CLASS}>No chats found</div>
  }

  function renderMatch(match: ChatSearchMatch) {
    const href = chatSearchHref(organizationId, match)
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
      {top.length > 0 && <h3 className={STATUS_ROW_CLASS}>Top matches</h3>}
      {top.map(renderMatch)}
      {top.length > 0 && recent.length > 0 && <h3 className={STATUS_ROW_CLASS}>Recent</h3>}
      {recent.map(renderMatch)}
      {search.hasNextPage && (
        <Chip
          fullWidth
          className='text-small text-[var(--text-muted)]'
          disabled={search.isFetchingNextPage}
          onClick={() => void search.fetchNextPage()}
        >
          {search.isFetchingNextPage ? 'Loading…' : 'More results'}
        </Chip>
      )}
    </div>
  )
}
