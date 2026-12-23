'use client'

import { useEffect, useMemo, useState } from 'react'
import { ChipLink, cn, focusRingOutsetClass } from '@sim/emcn'
import { useQueryStates } from 'nuqs'
import { ResourceLoadError, ResourceNoResults } from '@/components/resource-states'
import { ActivityStatus } from '@/components/ui/activity-status'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { useSession } from '@/lib/auth/client'
import { type ResourceScope, resourceScopeKey } from '@/lib/core/resource-scope'
import { organizationRoutes } from '@/lib/navigation/paths'
import { SearchFilters } from '@/app/workspace/[workspaceId]/home/components/knowledge-search-results/search-filters'
import {
  groupResultsByDocument,
  handleResultsKeyDown,
  isQuestionLikeQuery,
  type SearchResultsProps,
  toSource,
} from '@/app/workspace/[workspaceId]/home/components/knowledge-search-results/utils'
import { SourceCard } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-card'
import {
  resourceUrlKeys,
  searchFilterParsers,
  searchFiltersFromParams,
} from '@/app/workspace/[workspaceId]/home/search-params'
import { useWorkspaceKnowledgeSearch } from '@/hooks/queries/kb/knowledge'

/** Statuses of an account the search could not read at all. */
const UNSEARCHED_STATUSES: ReadonlySet<string> = new Set([
  'unavailable',
  'timeout',
  'rate_limited',
  'reconnect',
])

type KnowledgeSearchResultsProps = (
  { workspaceId: string; scope?: never } | { scope: ResourceScope; workspaceId?: never }
) &
  Omit<SearchResultsProps, 'scope' | 'suppliedFilters'> & {
    /** A tool-owned search keeps its exact scope instead of inheriting page filters. */
    filters?: WorkspaceSearchFilters
  }

/** A new query or access scope starts a fresh search and rolling-date anchor. */
export function KnowledgeSearchResults({
  workspaceId,
  scope: suppliedScope,
  query,
  filters: suppliedFilters,
  topK,
  nativeQueries,
  reuseFreshResult,
  onSummarize,
  onAskAssistant,
  onSearchChange,
  onClearSearch,
}: KnowledgeSearchResultsProps) {
  const scope: ResourceScope = suppliedScope ?? { kind: 'workspace', workspaceId: workspaceId! }
  const { data: session } = useSession()
  const trimmed = query.trim()
  const Results = LiveSearchResults
  return (
    <Results
      key={JSON.stringify([resourceScopeKey(scope), session?.user?.id, trimmed])}
      scope={scope}
      query={trimmed}
      suppliedFilters={suppliedFilters}
      topK={topK}
      nativeQueries={nativeQueries}
      reuseFreshResult={reuseFreshResult}
      onSummarize={onSummarize}
      onAskAssistant={onAskAssistant}
      onSearchChange={onSearchChange}
      onClearSearch={onClearSearch}
    />
  )
}

/** Live results do not mount index or sync-status queries. */
function LiveSearchResults({
  scope,
  query,
  suppliedFilters,
  topK,
  nativeQueries,
  reuseFreshResult,
  onSummarize,
  onAskAssistant,
  onSearchChange,
  onClearSearch,
}: SearchResultsProps) {
  const [hasShownFilters, setHasShownFilters] = useState(false)
  const [searchedAt] = useState(() => Date.now())
  const [params, setParams] = useQueryStates(searchFilterParsers, resourceUrlKeys)
  const filters = useMemo(
    () => suppliedFilters ?? searchFiltersFromParams(params, searchedAt),
    [suppliedFilters, params.source, params.updated, params.from, params.to, searchedAt]
  )
  const awaitingRange =
    !suppliedFilters && params.updated === 'custom' && !(params.from && params.to)
  const search = useWorkspaceKnowledgeSearch(
    scope,
    awaitingRange ? '' : query,
    filters,
    topK ?? 20,
    {
      nativeQueries,
      reuseFreshResult,
    }
  )
  const { isPending, isFetching, isError, refetch } = search
  const data = isBlockingQueryError(search) ? undefined : search.data
  useEffect(() => {
    onSearchChange?.({
      scope,
      query,
      filters,
      ...(topK ? { topK } : {}),
      ...(nativeQueries ? { nativeQueries } : {}),
    })
  }, [
    scope.kind,
    scope.kind === 'organization' ? scope.organizationId : scope.workspaceId,
    query,
    filters,
    topK,
    nativeQueries,
    onSearchChange,
  ])
  const showFilters = hasShownFilters || data !== undefined || awaitingRange || isError
  if (showFilters && !hasShownFilters) setHasShownFilters(true)
  const documents = groupResultsByDocument(data?.results ?? [])
  const settled = !awaitingRange && !isPending && !isFetching && !isError
  const complete = data?.retrieval.status === 'complete'
  const questionLike = isQuestionLikeQuery(query)
  const askAssistant = (label: string) =>
    onAskAssistant && (
      <button
        type='button'
        onClick={() => onAskAssistant(query, filters)}
        className={cn(
          'rounded-sm text-[var(--brand-blue)] transition-colors hover-hover:underline',
          focusRingOutsetClass
        )}
      >
        {label}
      </button>
    )
  const accounts = data?.live?.accounts ?? []
  const someUnsearched = accounts.some(({ status }) => UNSEARCHED_STATUSES.has(status))
  const noneSearched = accounts.every(({ status }) => UNSEARCHED_STATUSES.has(status))
  /** When no app could be searched, the messages below say so instead. */
  const foundNothing = settled && documents.length === 0 && (complete || !noneSearched)
  const sources = [
    ...new Set([
      ...accounts.map((account) => account.provider),
      ...(filters.source ? [filters.source] : []),
    ]),
  ]
  const filterCount = suppliedFilters
    ? 0
    : Number(Boolean(params.source)) + Number(params.updated !== 'any')
  /** Pending covers the wait for the session too, so the view never sits blank under the field. */
  const searching = !awaitingRange && !isError && (isFetching || isPending)
  return (
    <div aria-busy={searching} className='flex flex-col'>
      {searching && (
        <div className='px-2 py-2'>
          <ActivityStatus label={isPending ? 'Searching' : 'Updating results'} isActive />
        </div>
      )}
      {awaitingRange && <p className='px-2 py-2 text-caption'>Choose the days to search</p>}
      {isError && (
        <ResourceLoadError
          message="Couldn't run search"
          onRetry={() => void refetch()}
          isRetrying={isFetching}
        />
      )}
      {!suppliedFilters && showFilters && <SearchFilters sourceTypes={sources} />}
      {foundNothing && (
        <div role='status' className='px-2 py-2 text-sm text-[var(--text-muted)]'>
          {onClearSearch ? (
            <ResourceNoResults
              noun='results'
              search={query}
              filterCount={filterCount}
              onClear={() => {
                if (filterCount > 0) void setParams(null)
                onClearSearch()
              }}
            />
          ) : (
            'No matching results'
          )}
          {!complete && <p>Some apps weren't fully searched</p>}
        </div>
      )}
      {!isFetching && data?.live && accounts.length === 0 && (
        <div className='flex items-center gap-2 px-2 py-2'>
          <p role='status' className='text-caption text-[var(--text-muted)]'>
            No connected apps for this search
          </p>
          <ChipLink
            variant='border-shadow'
            href={
              scope.kind === 'organization'
                ? organizationRoutes(scope.organizationId).integrations
                : `/workspace/${scope.workspaceId}/integrations`
            }
          >
            Connect apps
          </ChipLink>
        </div>
      )}
      {someUnsearched && (documents.length > 0 || noneSearched) && (
        <p role='status' className='px-2 py-1 text-caption leading-4.5 text-[var(--text-muted)]'>
          {noneSearched
            ? "Couldn't search your apps"
            : "Some apps couldn't be searched. Showing available results."}
        </p>
      )}
      {!data?.live && data?.retrieval.status === 'partial' && (
        <p className='px-2 py-1 text-caption leading-4.5 text-[var(--text-muted)]'>
          Results are incomplete. Try a narrower search.
        </p>
      )}
      <div
        role='region'
        aria-label='Search results'
        aria-busy={isFetching}
        className='flex flex-col'
        onKeyDown={handleResultsKeyDown}
      >
        {documents.map((result) => (
          <SourceCard
            key={result.documentId}
            source={toSource(result, query, scope)}
            query={query}
            onSummarize={
              isFetching || !onSummarize
                ? undefined
                : (cited) =>
                    onSummarize(`Summarize "${cited.title ?? cited.url}"`, {
                      ...filters,
                      documentIds: [result.documentId],
                    })
            }
          />
        ))}
      </div>
      {settled && onAskAssistant && (foundNothing || (documents.length > 0 && questionLike)) && (
        <p className='px-2 pt-3 pb-2 text-caption leading-4.5 text-[var(--text-muted)]'>
          {!foundNothing ? (
            <>Search matches keywords. For a direct answer, {askAssistant('ask Assistant')}.</>
          ) : questionLike ? (
            <>Search matches keywords, so try fewer words or {askAssistant('ask Assistant')}.</>
          ) : (
            <>You can {askAssistant('ask Assistant')} instead.</>
          )}
        </p>
      )}
    </div>
  )
}
