'use client'

import { useState } from 'react'
import { Chip, toast } from '@sim/emcn'
import { File, Link, Settings, Sparkles } from '@sim/emcn/icons'
import { createLogger } from '@sim/logger'
import { Command } from 'cmdk'
import { useRouter } from 'next/navigation'
import { CHAT_SEARCH_QUERY_MAX_LENGTH } from '@/lib/api/contracts/mothership-chats'
import { MothershipHandoffStorage } from '@/lib/core/utils/browser-storage'
import { sendMothershipMessage } from '@/lib/mothership/events'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import {
  chatSearchHref,
  ChatSearchSnippet,
} from '@/app/o/[organizationId]/components/organization-sidebar/components/chats-section/chat-search-results'
import { useOrganizationChats } from '@/app/o/[organizationId]/components/organization-sidebar/hooks'
import { useOrganizationWorkspaces } from '@/app/o/[organizationId]/components/organization-sidebar/hooks/use-organization-workspaces'
import {
  groupResultsByDocument,
  toSource,
} from '@/app/workspace/[workspaceId]/home/components/knowledge-search-results/utils'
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
import { useWorkspaceKnowledgeSearch } from '@/hooks/queries/kb/knowledge'
import { useOrganizationChatSearch } from '@/hooks/queries/mothership-chats'
import { useDebounce } from '@/hooks/use-debounce'
import { useSearchModalStore } from '@/stores/modals/search/store'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const logger = createLogger('OrganizationSearchResults')

const RECENT_CHAT_LIMIT = 8
const SEARCH_RESULT_LIMIT = 20
/** Marks a Sim Search row's cmdk value apart from the palette's own rows. */
const RESULT_PREFIX = 'result-'
const SETTINGS_ID = 'settings'

interface SearchRow {
  id: string
  title: string
  url: string
}

interface OrganizationSearchResultsProps {
  organizationId: string
  canSearchChats: boolean
  /** Sim Search: the viewer can search the organization's connected apps. */
  canSearch: boolean
  /** Summarize hands a link to Assistant, which needs chat. */
  canSummarize: boolean
  pages: SidebarNavItemData[]
}

/**
 * The organization's command palette: the sidebar's destinations with Home first, workspaces,
 * chats, then Settings last. Tab switches it to Sim Search, which searches the text at once, as
 * Enter does on text nothing matches; the highlighted link offers Copy link and Summarize.
 */
export function OrganizationSearchResults({
  organizationId,
  canSearchChats,
  canSearch,
  canSummarize,
  pages,
}: OrganizationSearchResultsProps) {
  const router = useRouter()
  const routes = organizationRoutes(organizationId)
  const setOpen = useSearchModalStore((state) => state.setOpen)
  const [value, setValue] = useState('')
  const [submitted, setSubmitted] = useState('')
  const query = value.trim()
  const debounced = useDebounce(query, SEARCH_DEBOUNCE_MS)
  const { workspaces, isLoading, isFailed } = useOrganizationWorkspaces(organizationId)
  const {
    chats,
    isLoading: loadingChats,
    isFailed: chatsFailed,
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
  const hasMoreChats = canSearchChats && Boolean(query) && search.hasNextPage
  const failed = isFailed || (canSearchChats && (query ? search.isError : chatsFailed))
  const results = search.data?.pages.flatMap((page) => page.chats) ?? []
  /** Stays after the last page: the palette jumps to its top when the selected row unmounts. */
  const showMoreRow = hasMoreChats || (search.data?.pages.length ?? 0) > 1
  const matches = !canSearchChats
    ? []
    : query
      ? results.map((match) => ({
          id: match.id,
          name: match.title ?? 'New chat',
          href: chatSearchHref(organizationId, match),
          snippet: match.snippet,
        }))
      : chats.slice(0, RECENT_CHAT_LIMIT).map((chat) => ({ ...chat, snippet: undefined }))
  const workspaceResults = scoreSectionItems('workspaces', workspaces, (item) => item.name, query)
  const pageResults = scoreSectionItems(
    'pages',
    [...pages, { id: SETTINGS_ID, label: 'Settings', icon: Settings, href: routes.settings }],
    (item) => item.label,
    query
  )
  const destinations = pageResults.filter(({ item }) => item.id !== SETTINGS_ID)
  const settings = pageResults.filter(({ item }) => item.id === SETTINGS_ID)
  const feedback = failed
    ? 'Some results failed to load. Try again.'
    : waiting
      ? 'Searching chats…'
      : undefined

  const searchRows: SearchRow[] = groupResultsByDocument(simSearch.data?.results ?? []).map(
    (result) => ({
      id: result.documentId,
      title: result.documentName ?? 'Untitled',
      url: toSource(result, submitted, scope).url,
    })
  )
  const searching = Boolean(submitted) && simSearch.isPending && simSearch.isFetching
  const noSources = simSearch.data?.live?.accounts.length === 0
  const searchEmpty = !submitted
    ? undefined
    : searching
      ? 'Searching…'
      : simSearch.isError
        ? 'Search couldn’t run'
        : noSources
          ? 'No connected apps to search'
          : 'No matching results'

  const close = () => setOpen(false)
  const navigate = (href: string) => {
    close()
    useSettingsDirtyStore.getState().requestLeave(() => router.push(href))
  }
  const copyLink = (row: SearchRow) => {
    navigator.clipboard.writeText(row.url).catch((error) => {
      logger.error('Failed to copy search link', { error })
      toast.error('Failed to copy link')
    })
  }
  /** A new Assistant turn bound to this one document: on Home when it is open, else on arrival. */
  const summarize = (row: SearchRow) => {
    const message = `Summarize "${row.title}"`
    const turn = { requestMode: 'assistant' as const, assistantSearch: { documentIds: [row.id] } }
    close()
    if (sendMothershipMessage({ content: message, ...turn })) return
    if (!MothershipHandoffStorage.store({ message, ...turn }, { organizationId })) return
    router.push(`${routes.home}?mode=assistant`)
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

  const pageGroup = (entries: typeof pageResults) =>
    entries.length > 0 && (
      <Command.Group className={GROUP_HEADING_CLASSNAME}>
        {entries.map(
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
    )

  return (
    <SearchModal
      open
      onOpenChange={setOpen}
      search={value}
      onSearchChange={(text) => setValue(text.slice(0, CHAT_SEARCH_QUERY_MAX_LENGTH))}
      selectionKey={`${query}:${matches[0]?.id ?? ''}`}
      emptyMessage={feedback ?? (isLoading ? 'Searching…' : undefined)}
      alternate={
        canSearch
          ? {
              label: 'Search',
              placeholder: 'Search your company’s knowledge…',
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
                      onSelect={() => window.open(row.url, '_blank', 'noopener,noreferrer')}
                    >
                      <File className='size-4 shrink-0 text-[var(--text-icon)]' />
                      <span className='min-w-0 flex-1 truncate text-[var(--text-body)]'>
                        {row.title}
                      </span>
                    </Command.Item>
                  ))}
                </Command.Group>
              ),
            }
          : undefined
      }
    >
      {feedback &&
        (workspaceResults.length > 0 ||
          pageResults.length > 0 ||
          matches.length > 0 ||
          showMoreRow) && (
          <div role='status' className='px-3 py-2 text-sm text-[var(--text-muted)]'>
            {feedback}
          </div>
        )}
      {pageGroup(destinations)}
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
              <span aria-hidden className='size-4 shrink-0' />
              {search.isFetchingNextPage
                ? 'Loading…'
                : hasMoreChats
                  ? 'More chats'
                  : 'No more chats'}
            </Command.Item>
          )}
        </Command.Group>
      )}
      {pageGroup(settings)}
    </SearchModal>
  )
}
