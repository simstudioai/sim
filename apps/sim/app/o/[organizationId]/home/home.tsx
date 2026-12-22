'use client'

import { lazy, Suspense, useCallback, useEffect, useState, useTransition } from 'react'
import { Chip, cn } from '@sim/emcn'
import { Blimp, Plus, Search, Sparkles } from '@sim/emcn/icons'
import { generateId } from '@sim/utils/id'
import { usePathname, useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { HEADER_ACTION_CLUSTER } from '@/components/page-header-bar'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { BrowserStorage } from '@/lib/core/utils/browser-storage'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  OrganizationConversation,
  type OrganizationSummaryRequest,
} from '@/app/o/[organizationId]/components/organization-conversation'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { HomeFallback } from '@/app/workspace/[workspaceId]/home/home-fallback'
import {
  organizationSearchParsers,
  organizationSearchUrlKeys,
} from '@/ee/sim-search/components/search/search-params'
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
  /** An Assistant conversation opened from its own URL. */
  chatId?: string
}

/**
 * The organization's Home: one landing whose modes are the viewer's ways in. Agent builds, for
 * viewers who can build; Assistant answers from the organization's knowledge and Search lists
 * documents, for viewers who can search. The mode lives in the URL; with none, builders land in
 * Agent and everyone else in the search view they last picked.
 */
export function OrganizationHome({ userId, userName, chatId }: OrganizationHomeProps) {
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
  const conversationMode: HomeMode | null =
    chatId || pathname.startsWith(`${routes.search}/chat/`)
      ? 'assistant'
      : pathname.startsWith(`${routes.root}/chat/`)
        ? 'agent'
        : null
  const [{ q, mode }, setParams] = useQueryStates(
    organizationSearchParsers,
    organizationSearchUrlKeys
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
  const [conversationInstance, setConversationInstance] = useState(0)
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

  if ((activeMode === 'agent' || activeMode === 'assistant') && !opened[activeMode])
    setOpened((current) => ({ ...current, [activeMode]: true }))

  if (modes.length === 0) return null

  const changeMode = (next: HomeMode) => {
    void setParams({ mode: next }, { history: 'push' })
  }
  /** Only a search view the person picks becomes their default; links and Summarize never change it. */
  const pickMode = (next: HomeMode) => {
    if (next !== 'agent') BrowserStorage.setItem(preferenceKey, next)
    changeMode(next)
  }
  const startNew = () => {
    setSummaries([])
    const { clearDraft } = useMothershipDraftsStore.getState()
    const scope = `${userId}:organization:${organization.id}`
    if (activeMode === 'assistant') clearDraft(`${scope}:search-assistant`)
    if (activeMode === 'search') {
      clearDraft(`${scope}:search`)
      clearDraft(`${scope}:search:query:`)
    }
    startNewTransition(() => {
      setConversationInstance((current) => current + 1)
      router.push(`${routes.home}?mode=${activeMode}`, { scroll: false })
    })
  }
  const summarize = (message: string, assistantSearch: WorkspaceSearchFilters) => {
    setSummaries((current) => [...current, { id: generateId(), message, assistantSearch }])
    changeMode('assistant')
  }

  const newLabel = activeMode === 'search' ? 'New search' : 'New chat'
  const showNew = Boolean(conversationMode) || (activeMode === 'search' && Boolean(q.trim()))
  const header =
    modes.length > 1 || showNew ? (
      <>
        {modes.length > 1 && (
          <nav aria-label='Home modes' className={HEADER_ACTION_CLUSTER}>
            {modes.map((entry) => (
              <Chip
                key={entry.value}
                active={activeMode === entry.value}
                aria-current={activeMode === entry.value ? 'page' : undefined}
                leftIcon={entry.icon}
                mobileCompact
                onClick={() => pickMode(entry.value)}
              >
                {entry.label}
              </Chip>
            ))}
          </nav>
        )}
        {showNew && (
          <Chip
            leftIcon={Plus}
            aria-label={newLabel}
            onClick={startNew}
            disabled={isStartingNew}
            mobileCompact
          >
            <span className='hidden md:inline'>{newLabel}</span>
            <span className='md:hidden'>New</span>
          </Chip>
        )}
      </>
    ) : undefined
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
          key={conversationInstance}
          requestMode={requestMode}
          userName={userName}
          chatId={requestMode === conversationMode ? chatId : undefined}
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
      <div className='flex h-full min-h-0 min-w-0 flex-col [--workspace-content-title-bar-inset:0px]'>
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
