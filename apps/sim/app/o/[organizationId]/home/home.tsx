'use client'

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
} from 'react'
import { Chip, ChipTabs, cn } from '@sim/emcn'
import { Blimp, Plus, Search, Sparkles } from '@sim/emcn/icons'
import { generateId } from '@sim/utils/id'
import { usePathname, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { HomeFallback } from '@/components/home'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { BrowserStorage } from '@/lib/core/utils/browser-storage'
import {
  MOTHERSHIP_NEW_CHAT_EVENT,
  MOTHERSHIP_SEND_MESSAGE_EVENT,
  type MothershipSendMessageDetail,
} from '@/lib/mothership/events'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  OrganizationConversation,
  type OrganizationSummaryRequest,
} from '@/app/o/[organizationId]/components/organization-conversation'
import {
  organizationDraftKey,
  SEARCH_QUERY_DRAFT_SURFACE,
} from '@/app/o/[organizationId]/home/drafts'
import {
  organizationHomeParsers,
  organizationHomeUrlKeys,
  serializeOrganizationHome,
} from '@/app/o/[organizationId]/home/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { searchFilterParsers } from '@/app/workspace/[workspaceId]/home/search-params'
import type { ChatRequestMode } from '@/app/workspace/[workspaceId]/home/types'
import { useMothershipDraftsStore } from '@/stores/mothership-drafts/store'

const SearchMode = lazy(() =>
  import('@/ee/sim-search/components/search/search').then((module) => ({
    default: module.SearchMode,
  }))
)

type HomeMode = 'agent' | 'assistant' | 'search'

const HOME_MODES = [
  { value: 'agent', label: 'Agent', icon: Blimp },
  { value: 'assistant', label: 'Assistant', icon: Sparkles },
  { value: 'search', label: 'Search', icon: Search },
] as const

interface OrganizationHomeProps {
  userId: string
  userName?: string
  /** A conversation opened from its own URL, shown in its mode's slot (Plan chats in Agent's). */
  chat?: { id: string; mode: ChatRequestMode }
}

/**
 * The organization's Home: one landing whose modes are the viewer's ways in. Agent builds, for
 * viewers who can build; Assistant answers from the organization's knowledge and Search lists
 * documents, for viewers who can search. The mode lives in the URL; with none, builders land in
 * Agent and everyone else in the search view they last picked.
 */
export function OrganizationHome({ userId, userName, chat }: OrganizationHomeProps) {
  const { organization, mothershipAvailable, canBuild, searchAccess } = useOrganizationContext()
  const available: Record<HomeMode, boolean> = {
    agent: mothershipAvailable && canBuild,
    assistant: mothershipAvailable && searchAccess.memberScoped,
    search: searchAccess.memberScoped,
  }
  const modes = HOME_MODES.filter((entry) => available[entry.value])
  const router = useRouter()
  const pathname = usePathname()
  const routes = organizationRoutes(organization.id)
  // The pathname, not the routed chat, decides: a new Agent chat replaces the URL in place.
  const conversationMode: HomeMode | null = pathname.startsWith(`${routes.searchChats}/`)
    ? 'assistant'
    : pathname.startsWith(`${routes.root}/chat/`)
      ? 'agent'
      : null
  const [{ q, mode }, setParams] = useQueryStates(
    { ...organizationHomeParsers, ...searchFilterParsers },
    organizationHomeUrlKeys
  )
  const requested = mode ?? conversationMode ?? (q.trim() ? 'search' : null)
  const activeMode: HomeMode | null =
    requested && available[requested]
      ? requested
      : available.agent
        ? 'agent'
        : modes.length === 1
          ? modes[0].value
          : null
  const preferenceKey = `organization-search-view:${userId}:${organization.id}`
  const [opened, setOpened] = useState<Record<'agent' | 'assistant', boolean>>({
    agent: activeMode === 'agent',
    assistant: activeMode === 'assistant',
  })
  /** Bumped per mode by New, so starting over in one mode leaves the other's conversation alone. */
  const [conversationInstance, setConversationInstance] = useState<
    Record<'agent' | 'assistant', number>
  >({ agent: 0, assistant: 0 })
  const [isStartingNew, startNewTransition] = useTransition()
  const [summaries, setSummaries] = useState<OrganizationSummaryRequest[]>([])
  const consumeSummary = useCallback(
    (id: string) => setSummaries((current) => current.filter((request) => request.id !== id)),
    []
  )
  const needsPreference = !activeMode && modes.length > 1
  useEffect(() => {
    if (!needsPreference) return
    const saved = BrowserStorage.getItem<unknown>(preferenceKey, null)
    // Pin the mode to this history entry so Back survives a later preference change.
    void setParams({ mode: saved === 'search' ? 'search' : 'assistant' })
  }, [needsPreference, preferenceKey, setParams])

  /** The palette's Summarize, claimed here so an open Home answers it in Assistant. */
  const claimSummary = useEffectEvent((event: Event) => {
    const { detail } = event as CustomEvent<MothershipSendMessageDetail>
    if (detail.requestMode !== 'assistant' || !detail.assistantSearch || detail.resumeUserMessageId)
      return
    event.preventDefault()
    const { message, assistantSearch } = detail
    setSummaries((current) => [...current, { id: generateId(), message, assistantSearch }])
    void setParams({ mode: 'assistant' }, { history: 'push' })
  })
  const claimsSummaries = available.assistant && !conversationMode
  useEffect(() => {
    if (!claimsSummaries) return
    window.addEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, claimSummary)
    return () => window.removeEventListener(MOTHERSHIP_SEND_MESSAGE_EVENT, claimSummary)
  }, [claimsSummaries])

  /**
   * The sidebar's New chat, claimed here because a chat started in place stays mounted under its
   * new URL, so navigating to Home alone would keep it. Search starts the default chat mode.
   */
  const claimNewChat = useEffectEvent((event: Event) => {
    const mode =
      activeMode === 'agent' || activeMode === 'assistant'
        ? activeMode
        : available.agent
          ? 'agent'
          : available.assistant
            ? 'assistant'
            : null
    if (!mode) return
    event.preventDefault()
    startNew(mode)
  })
  useEffect(() => {
    window.addEventListener(MOTHERSHIP_NEW_CHAT_EVENT, claimNewChat)
    return () => window.removeEventListener(MOTHERSHIP_NEW_CHAT_EVENT, claimNewChat)
  }, [])

  const rootRef = useRef<HTMLDivElement>(null)
  const pickedFromTabsRef = useRef(false)
  /**
   * Each mode draws its own tabs, and the one left behind goes inert with the tab that had focus.
   * After a switch made from the tabs, the new mode's current tab takes focus back, unless the mode
   * already moved it somewhere (Search focuses its field).
   */
  useEffect(() => {
    if (!pickedFromTabsRef.current) return
    pickedFromTabsRef.current = false
    const focused = document.activeElement
    if (focused && focused !== document.body && !focused.closest('[inert]')) return
    const tabs = rootRef.current?.querySelectorAll<HTMLElement>(
      '[aria-label="Home modes"] [aria-current="page"]'
    )
    Array.from(tabs ?? [])
      .find((tab) => !tab.closest('[inert]'))
      ?.focus()
  }, [activeMode])

  if ((activeMode === 'agent' || activeMode === 'assistant') && !opened[activeMode])
    setOpened((current) => ({ ...current, [activeMode]: true }))

  if (modes.length === 0) return null

  const changeMode = (next: HomeMode) => {
    // nuqs writes an unchanged value too, which would push a duplicate history entry.
    if (next === activeMode) return
    void setParams({ mode: next }, { history: 'push' })
  }
  /** Only a search view the person picks becomes their default; links and Summarize never change it. */
  const pickMode = (next: HomeMode) => {
    if (next !== 'agent') BrowserStorage.setItem(preferenceKey, next)
    pickedFromTabsRef.current = true
    changeMode(next)
  }
  /** Starts over in `mode`: a fresh conversation, or Search with no query or filters. */
  const startNew = (mode: HomeMode) => {
    setSummaries([])
    const { clearDraft } = useMothershipDraftsStore.getState()
    const draftKey = (surface: string) => organizationDraftKey(userId, organization.id, surface)
    if (mode === 'assistant') clearDraft(draftKey('search-assistant'))
    if (mode === 'search') {
      clearDraft(draftKey('search'))
      // Only the empty query's draft: each committed query keeps its own, which Back restores.
      clearDraft(draftKey(SEARCH_QUERY_DRAFT_SURFACE))
    }
    startNewTransition(() => {
      if (mode === 'agent' || mode === 'assistant')
        setConversationInstance((current) => ({ ...current, [mode]: current[mode] + 1 }))
      if (pathname === routes.home)
        void setParams(
          {
            q: null,
            mode,
            // Search shows its filters only beside a query, so none may outlive the query they narrowed.
            source: null,
            updated: null,
            from: null,
            to: null,
          },
          { history: 'push', scroll: false }
        )
      else router.push(serializeOrganizationHome(routes.home, { mode }), { scroll: false })
    })
  }
  const summarize = (message: string, assistantSearch: WorkspaceSearchFilters) => {
    setSummaries((current) => [...current, { id: generateId(), message, assistantSearch }])
    changeMode('assistant')
  }

  const showNewSearch = activeMode === 'search' && Boolean(q.trim())
  const header =
    modes.length > 1 || showNewSearch ? (
      <>
        {modes.length > 1 && activeMode && (
          <ChipTabs
            aria-label='Home modes'
            options={modes}
            value={activeMode}
            onChange={pickMode}
          />
        )}
        {showNewSearch && (
          <div className='ml-auto flex'>
            <Chip
              leftIcon={Plus}
              aria-label='New search'
              onClick={() => startNew('search')}
              disabled={isStartingNew}
              disabledReason='Starting a new search'
              mobileCompact
              edge='end'
            >
              <span className='hidden md:inline'>New search</span>
              <span className='md:hidden'>New</span>
            </Chip>
          </div>
        )}
      </>
    ) : undefined
  const routedChat = (slot: 'agent' | 'assistant') =>
    chat && (chat.mode === 'assistant') === (slot === 'assistant') ? chat : undefined
  const conversation = (requestMode: 'agent' | 'assistant') =>
    available[requestMode] &&
    opened[requestMode] && (
      <div
        inert={activeMode !== requestMode}
        className={cn(
          'min-h-0 min-w-0 flex-1 flex-col',
          activeMode === requestMode ? 'flex' : 'hidden'
        )}
      >
        <OrganizationConversation
          key={conversationInstance[requestMode]}
          requestMode={routedChat(requestMode)?.mode ?? requestMode}
          userName={userName}
          chatId={routedChat(requestMode)?.id}
          header={header}
          active={activeMode === requestMode}
          {...(requestMode === 'assistant'
            ? { summaryRequest: summaries[0], onSummaryConsumed: consumeSummary }
            : {})}
        />
      </div>
    )
  return (
    <div className='h-full min-h-0 min-w-0 bg-[var(--bg)] pt-[var(--workspace-content-title-bar-inset)]'>
      <div
        ref={rootRef}
        className='flex h-full min-h-0 min-w-0 flex-col [--workspace-content-title-bar-inset:0px]'
      >
        {conversation('agent')}
        {conversation('assistant')}
        {!activeMode && <HomeFallback />}
        {activeMode === 'search' && (
          <Suspense fallback={<HomeFallback header={header} />}>
            <SearchMode
              userId={userId}
              firstName={userName?.split(' ')[0]}
              header={header}
              onSummarize={available.assistant ? summarize : undefined}
            />
          </Suspense>
        )}
      </div>
    </div>
  )
}
