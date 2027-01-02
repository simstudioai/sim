'use client'

import { type ReactNode, useCallback, useDeferredValue, useEffect, useRef, useState } from 'react'
import { Chip, chipIconSlotClass, OverflowText } from '@sim/emcn'
import { HelpCircle, Link, RefreshCw, Settings, Sparkles } from '@sim/emcn/icons'
import { Command } from 'cmdk'
import { useRouter } from 'next/navigation'
import { LoadingStatus } from '@/components/ui'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import {
  CHAT_SEARCH_QUERY_MAX_LENGTH,
  type ChatSearchMatch,
} from '@/lib/api/contracts/mothership-chats'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { sendMothershipMessage } from '@/lib/mothership/events'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  organizationChatHref,
  useOrganizationChats,
} from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { useOrganizationWorkspaces } from '@/app/o/[organizationId]/components/organization-sidebar/hooks/use-organization-workspaces'
import { serializeOrganizationHome } from '@/app/o/[organizationId]/home/search-params'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import {
  groupResultsByDocument,
  toSource,
} from '@/app/workspace/[workspaceId]/home/components/knowledge-search-results/utils'
import { SourceIcon } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip'
import { useRecordSourceOpen } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'
import type { SidebarNavItemData } from '@/app/workspace/[workspaceId]/w/components/sidebar/components'
import {
  MemoizedActionItem,
  MemoizedTaskItem,
  MemoizedWorkspaceItem,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/components/command-items'
import { SearchDialog } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/search-modal'
import {
  COMMAND_ITEM_CLASSNAME,
  GROUP_HEADING_CLASSNAME,
  scoreSectionItems,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/utils'
import { useWorkspaceKnowledgeSearch } from '@/hooks/queries/kb/knowledge'
import { useOrganizationChatSearch } from '@/hooks/queries/mothership-chats'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useSearchModalStore } from '@/stores/modals/search/store'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const RECENT_CHAT_LIMIT = 8
const SEARCH_RESULT_LIMIT = 20
/** Marks a Sim Search row's cmdk value apart from the palette's own rows. */
const RESULT_PREFIX = 'result-'
const SETTINGS_ID = 'settings'
const HELP_ID = 'help'

interface SnippetProps {
  snippet: NonNullable<ChatSearchMatch['snippet']>
}

/** The snippet as text, its matched words drawn in the body color against muted surroundings. */
function ChatSearchSnippet({ snippet }: SnippetProps) {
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

interface SearchRow {
  id: string
  title: string
  source: SourceTagData
}

interface OrganizationSearchResultsProps {
  organizationId: string
  canSearchChats: boolean
  /** Sim Search: the viewer can search the organization's connected apps. */
  canSearch: boolean
  /** Summarize hands a link to Assistant, which needs chat. */
  canSummarize: boolean
  pages: SidebarNavItemData[]
  /** Opens the Help modal, as the sidebar's footer does. */
  onOpenHelp: () => void
}

/**
 * The organization's command palette: Navigation (the sidebar's destinations, Home first and
 * Settings last), workspaces, then chats. Tab switches it to Sim Search, which searches the text at once, as
 * Enter does on text nothing matches; the highlighted link offers Copy link and Summarize.
 */
export function OrganizationSearchResults({
  organizationId,
  canSearchChats,
  canSearch,
  canSummarize,
  pages,
  onOpenHelp,
}: OrganizationSearchResultsProps) {
  const router = useRouter()
  const recordSourceOpen = useRecordSourceOpen('search')
  const routes = organizationRoutes(organizationId)
  const setOpen = useSearchModalStore((state) => state.setOpen)
  const [value, setValue] = useState('')
  const [submitted, setSubmitted] = useState('')
  const query = value.trim()
  /** Ranking trails typing, so a keystroke never waits on scoring every workspace. */
  const rankedQuery = useDeferredValue(query)
  const debounced = useSearchFilterValue(query, SEARCH_DEBOUNCE_MS)
  const {
    workspaces,
    isLoading,
    isFailed,
    refetch: refetchWorkspaces,
  } = useOrganizationWorkspaces(organizationId)
  const {
    chats,
    isLoading: loadingChats,
    isFailed: chatsFailed,
    refetch: refetchRecentChats,
  } = useOrganizationChats(organizationId, canSearchChats && !query)
  /** Blank while typing, so Enter never opens a match for an earlier query. */
  const search = useOrganizationChatSearch(
    organizationId,
    canSearchChats && query === debounced ? query : ''
  )
  const scope = { kind: 'organization' as const, organizationId }
  /** An empty query never enables the read, so nothing searches before the first submit. */
  const simSearch = useWorkspaceKnowledgeSearch(
    scope,
    canSearch ? submitted : '',
    undefined,
    SEARCH_RESULT_LIMIT
  )
  const waiting = canSearchChats && (query ? search.isPending : loadingChats)
  const searchFailed = canSearchChats && (query ? isBlockingQueryError(search) : chatsFailed)
  const failed = isFailed || searchFailed
  const results = readableData(search)?.pages.flatMap((page) => page.chats) ?? []
  /** Stays after the last page: the palette jumps to its top when the selected row unmounts. */
  const showMoreRow = search.hasNextPage || (search.data?.pages.length ?? 0) > 1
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
  const workspaceResults = scoreSectionItems(
    'workspaces',
    workspaces,
    (item) => item.name,
    rankedQuery
  )
  const pageResults = scoreSectionItems(
    'pages',
    [
      ...pages,
      { id: HELP_ID, label: 'Contact support', icon: HelpCircle },
      { id: SETTINGS_ID, label: 'Settings', icon: Settings, href: routes.settings },
    ],
    (item) => item.label,
    rankedQuery
  )
  /** Refetches whichever read failed: the workspaces, the chat search, or the recent chats. */
  const retry = () => {
    if (isFailed) void refetchWorkspaces()
    if (searchFailed) void (query ? search.refetch() : refetchRecentChats())
  }
  /** Screen-reader label for the unworded spinner while chats or workspaces load. */
  const pendingLabel = failed
    ? undefined
    : waiting
      ? 'Searching chats…'
      : isLoading
        ? 'Searching…'
        : undefined

  const searchRows: SearchRow[] = groupResultsByDocument(simSearch.data?.results ?? []).map(
    (result) => ({
      id: result.documentId,
      title: result.documentName ?? 'Untitled',
      source: toSource(result, submitted, scope),
    })
  )
  const searching = Boolean(submitted) && simSearch.isPending && simSearch.isFetching
  const noSources = simSearch.data?.live?.accounts.length === 0
  const searchEmpty = !submitted
    ? undefined
    : searching
      ? 'Searching…'
      : simSearch.isError
        ? "Couldn't search"
        : noSources
          ? 'No connected apps to search'
          : 'No matching results'

  const close = () => setOpen(false)
  const navigate = (href: string) => {
    close()
    useSettingsDirtyStore.getState().requestLeave(() => router.push(href))
  }
  const copyLink = (row: SearchRow) => {
    void copyWithToast(row.source.url, 'link')
  }
  /** A new Assistant turn bound to this one document: on Home when it is open, else on arrival. */
  const summarize = (row: SearchRow) => {
    const message = `Summarize "${row.title}"`
    const turn = { requestMode: 'assistant' as const, assistantSearch: { documentIds: [row.id] } }
    close()
    if (sendMothershipMessage({ content: message, ...turn })) return
    useSettingsDirtyStore.getState().requestLeave(() => {
      if (!MothershipHandoffStorage.store({ message, ...turn }, { organizationId })) return
      router.push(serializeOrganizationHome(routes.home, { mode: 'assistant' }))
    })
  }
  const resultActions = (selected: string) => {
    const row = searchRows.find((entry) => `${RESULT_PREFIX}${entry.id}` === selected)
    if (!row) return null
    return (
      <>
        <Chip
          size='sm'
          leftIcon={Link}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => copyLink(row)}
        >
          Copy link
        </Chip>
        {canSummarize && (
          <Chip
            size='sm'
            leftIcon={Sparkles}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => summarize(row)}
          >
            Summarize
          </Chip>
        )}
      </>
    )
  }

  const navigation = [
    ...pageResults.filter(({ item }) => item.id !== SETTINGS_ID),
    ...pageResults.filter(({ item }) => item.id === SETTINGS_ID),
  ]

  /** What each row does, by its cmdk value, so every row shares one stable `onSelect`. */
  const rowActions = new Map<string, () => void>()
  for (const { item } of navigation) {
    const href = item.href
    rowActions.set(
      `page-${item.id}`,
      href
        ? () => navigate(href)
        : () => {
            close()
            onOpenHelp()
          }
    )
  }
  for (const { item } of workspaceResults) {
    rowActions.set(`workspace-${item.id}`, () => navigate(`/workspace/${item.id}`))
  }
  for (const chat of matches) rowActions.set(`chat-${chat.id}`, () => navigate(chat.href))
  if (failed) rowActions.set('retry', retry)
  const rowActionsRef = useRef(rowActions)
  useEffect(() => {
    rowActionsRef.current = rowActions
  })
  const selectRow = useCallback((rowValue: string) => rowActionsRef.current.get(rowValue)?.(), [])

  const navigationGroup = navigation.length > 0 && (
    <Command.Group heading='Navigation' className={GROUP_HEADING_CLASSNAME}>
      {navigation.map(({ item }) => (
        <MemoizedActionItem
          key={item.id}
          value={`page-${item.id}`}
          name={item.label}
          icon={item.icon}
          onSelect={selectRow}
        />
      ))}
    </Command.Group>
  )

  return (
    <SearchDialog
      onOpenChange={setOpen}
      search={value}
      onSearchChange={(text) => setValue(text.slice(0, CHAT_SEARCH_QUERY_MAX_LENGTH))}
      selectionKey={`${rankedQuery}:${matches[0]?.id ?? ''}`}
      emptyMessage={pendingLabel}
      busy={Boolean(pendingLabel)}
      alternate={
        canSearch
          ? {
              label: 'Search',
              placeholder: 'Search your sources…',
              onSubmit: setSubmitted,
              submitted,
              emptyMessage: searchEmpty,
              busy: searching,
              actions: resultActions,
              children: !searching && searchRows.length > 0 && (
                <Command.Group heading='Results' className={GROUP_HEADING_CLASSNAME}>
                  {searchRows.map((row) => (
                    <Command.Item
                      key={row.id}
                      value={`${RESULT_PREFIX}${row.id}`}
                      className={COMMAND_ITEM_CLASSNAME}
                      onSelect={() => {
                        recordSourceOpen(row.source)
                        window.open(row.source.url, '_blank', 'noopener,noreferrer')
                      }}
                    >
                      <span className={chipIconSlotClass}>
                        <SourceIcon source={row.source} />
                      </span>
                      <OverflowText
                        label={row.title}
                        className='min-w-0 flex-1 text-[var(--text-primary)]'
                        focusTarget='nearest-interactive'
                      />
                    </Command.Item>
                  ))}
                </Command.Group>
              ),
            }
          : undefined
      }
    >
      {failed ? (
        <>
          <div role='status' className='px-3 py-2 text-sm text-[var(--text-muted)]'>
            Couldn't load some results
          </div>
          <MemoizedActionItem value='retry' name='Retry' icon={RefreshCw} onSelect={selectRow} />
        </>
      ) : (
        waiting &&
        (workspaceResults.length > 0 ||
          pageResults.length > 0 ||
          matches.length > 0 ||
          showMoreRow) && (
          <LoadingStatus inline className='flex px-3 py-2'>
            Searching chats…
          </LoadingStatus>
        )
      )}
      {navigationGroup}
      {workspaceResults.length > 0 && (
        <Command.Group heading='Workspaces' className={GROUP_HEADING_CLASSNAME}>
          {workspaceResults.map(({ item }) => (
            <MemoizedWorkspaceItem
              key={item.id}
              value={`workspace-${item.id}`}
              name={item.name}
              logoUrl={item.logoUrl}
              onSelect={selectRow}
            />
          ))}
        </Command.Group>
      )}
      {(matches.length > 0 || showMoreRow) && (
        <Command.Group heading='Chats' className={GROUP_HEADING_CLASSNAME}>
          {matches.map((chat) => (
            <MemoizedTaskItem
              key={chat.id}
              value={`chat-${chat.id}`}
              name={chat.name}
              onSelect={selectRow}
            >
              {chat.snippet && <ChatSearchSnippet snippet={chat.snippet} />}
            </MemoizedTaskItem>
          ))}
          {showMoreRow && (
            <Command.Item
              className={COMMAND_ITEM_CLASSNAME}
              value='more-chats'
              onSelect={() => {
                if (search.hasNextPage && !search.isFetchingNextPage) void search.fetchNextPage()
              }}
            >
              <span aria-hidden className='size-4 shrink-0' />
              {search.isFetchingNextPage ? (
                <LoadingStatus inline>Loading</LoadingStatus>
              ) : search.isFetchNextPageError ? (
                "Couldn't load chats. Try again"
              ) : search.hasNextPage ? (
                'More chats'
              ) : (
                'No more chats'
              )}
            </Command.Item>
          )}
        </Command.Group>
      )}
    </SearchDialog>
  )
}
