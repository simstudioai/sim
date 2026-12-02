'use client'

import { useMemo, useState } from 'react'
import { ChipSwitch, toast } from '@sim/emcn'
import { Download, SquareArrowUpRight, Users } from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import { requestRaw } from '@/lib/api/client/request'
import {
  exportPeopleSyncIssuesContract,
  PEOPLE_SYNC_ISSUE_CATEGORIES,
  type PeopleSyncIssueCategory,
  type PeopleSyncStatus,
} from '@/lib/api/contracts/people-sync'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  adminConsoleUrl,
  DIRECTORY_SOURCE_TEXT,
  describeIssue,
  ISSUE_CATEGORY_LABELS,
} from '@/lib/people/sync/issue-text'
import { PEOPLE_SEARCH_MAX_LENGTH } from '@/lib/people/validation'
import { saveBlob } from '@/lib/uploads/client/download'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { LoadingStatus } from '@/app/o/[organizationId]/people/loading-status'
import {
  syncIssuesParsers,
  syncIssuesUrlKeys,
} from '@/app/o/[organizationId]/people/sync-issues/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  ResourceLoadError,
  ResourceNoResults,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import type { SearchConfig } from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import {
  Resource,
  type ResourceColumn,
  type ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { usePeopleSyncIssues, usePeopleSyncStatus } from '@/hooks/queries/people-sync'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

const COLUMNS = [
  { id: 'name', header: 'Name', widthMultiplier: 0.55 },
  { id: 'login', header: 'Username', widthMultiplier: 1.3 },
  { id: 'problem', header: 'Problem', widthMultiplier: 1.6 },
  { id: 'outcome', header: 'What Sim did', widthMultiplier: 1.5 },
  { id: 'since', header: 'Since', widthMultiplier: 0.85 },
  { id: 'source', header: 'Source', widthMultiplier: 0.65 },
] as const satisfies readonly ResourceColumn[]

const SOURCE_LINK_LABELS = { okta: 'Okta', entra: 'Entra', scim: 'Source' } as const

const COUNT_KEYS = {
  review: 'needsReview',
  resolved: 'resolved',
  kept: 'kept',
  skipped: 'skipped',
  changed: 'changed',
} as const satisfies Record<PeopleSyncIssueCategory, keyof PeopleSyncStatus['issueCounts']>

interface SyncIssuesProps {
  organizationId: string
}

/** What the last directory sync skipped, kept or changed, a category at a time, for administrators. */
export function SyncIssues({ organizationId }: SyncIssuesProps) {
  const router = useRouter()
  const { viewer } = useOrganizationContext()
  const routes = organizationRoutes(organizationId)
  const [{ category, search }, setParams] = useQueryStates(syncIssuesParsers, syncIssuesUrlKeys)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setParams({ search: value }, options)
  )
  const query = useSearchFilterValue(search, SEARCH_DEBOUNCE_MS).trim()
  const status = usePeopleSyncStatus(organizationId, viewer.isAdmin)
  const sync = status.data?.sync ?? null
  const issues = usePeopleSyncIssues(
    organizationId,
    { category, search: query },
    viewer.isAdmin && Boolean(sync)
  )
  const [exporting, setExporting] = useState(false)
  const changingSearch = query !== search.trim()

  const rows: ResourceRow[] = useMemo(() => {
    if (!sync || changingSearch) return []
    return (issues.data?.pages ?? []).flatMap((page) =>
      page.issues.map((issue) => {
        const { problem, outcome } = describeIssue(issue, category, sync.source)
        const href = adminConsoleUrl(sync.source, sync.domain ?? sync.tenantId, issue.externalId)
        return {
          id: `${issue.externalId}:${issue.kind}`,
          cells: {
            name: { label: issue.name },
            login: { label: issue.login },
            problem: { label: problem },
            outcome: { label: outcome },
            since: timeCell(issue.since),
            source: href
              ? {
                  content: (
                    <a
                      href={href}
                      target='_blank'
                      rel='noopener noreferrer'
                      onClick={(event) => event.stopPropagation()}
                      aria-label={`Open ${issue.name} in ${DIRECTORY_SOURCE_TEXT[sync.source]}`}
                      className='flex min-w-0 items-center gap-1 whitespace-nowrap text-[var(--text-body)] hover:underline'
                    >
                      {SOURCE_LINK_LABELS[sync.source]}
                      <SquareArrowUpRight className='size-[14px] shrink-0 text-[var(--text-icon)]' />
                    </a>
                  ),
                }
              : { label: null },
          },
        }
      })
    )
  }, [issues.data?.pages, sync, category, changingSearch])

  const exportIssues = async () => {
    setExporting(true)
    try {
      const response = await requestRaw(exportPeopleSyncIssuesContract, {
        params: { id: organizationId },
        query: { search: query || undefined },
      })
      if (response.headers.get('X-Export-Truncated') === '1')
        toast.info('The export holds the first 100,000 issues.')
      saveBlob(
        await response.blob(),
        `directory-sync-issues-${new Date().toISOString().slice(0, 10)}.csv`
      )
    } catch {
      toast.error('Could not export sync issues.')
    } finally {
      setExporting(false)
    }
  }

  const counts = sync?.issueCounts
  const total = counts
    ? PEOPLE_SYNC_ISSUE_CATEGORIES.reduce((sum, key) => sum + counts[COUNT_KEYS[key]], 0)
    : 0
  const categoryOptions = PEOPLE_SYNC_ISSUE_CATEGORIES.map((value) => ({
    value,
    label: (
      <span className='flex items-center gap-1.5'>
        {ISSUE_CATEGORY_LABELS[value]}
        {counts && (
          <span className='text-[var(--text-muted)]'>
            {counts[COUNT_KEYS[value]].toLocaleString()}
          </span>
        )}
      </span>
    ),
  }))

  const searchConfig: SearchConfig = {
    value: search,
    maxLength: PEOPLE_SEARCH_MAX_LENGTH,
    onChange: setSearch,
    onClearAll: () => setSearch(''),
    placeholder: 'Search name, username or email...',
  }

  return (
    <Resource>
      <Resource.Header
        icon={Users}
        breadcrumbs={[
          { label: 'People', onClick: () => router.push(routes.people) },
          { label: 'Sync issues' },
        ]}
        actions={
          viewer.isAdmin && sync
            ? [
                {
                  id: 'export',
                  text: 'Export CSV',
                  icon: Download,
                  onSelect: () => void exportIssues(),
                  disabled: exporting || total === 0,
                },
              ]
            : []
        }
      />
      {!viewer.isAdmin ? (
        <EmptyState
          title='Only administrators can see sync issues'
          description='Ask an organization administrator to review the directory sync.'
        />
      ) : status.isPending ? (
        <LoadingStatus>Loading sync issues…</LoadingStatus>
      ) : status.isError ? (
        <ResourceLoadError message={status.error.message} onRetry={() => void status.refetch()} />
      ) : !sync ? (
        <EmptyState
          title='No directory connected'
          description='Connect a directory from People to see what a sync could not read.'
        />
      ) : (
        <>
          <div className='flex shrink-0 px-4 py-2'>
            <ChipSwitch
              aria-label='Issue category'
              value={category}
              options={categoryOptions}
              onChange={(next) => void setParams({ category: next })}
            />
          </div>
          <Resource.Options search={searchConfig} />
          <Resource.Table
            virtualized
            columns={COLUMNS}
            rows={rows}
            onLoadMore={() => void issues.fetchNextPage()}
            hasMore={issues.hasNextPage && !changingSearch}
            isLoadingMore={issues.isFetchingNextPage}
            isFetching={issues.isFetching}
            loadMoreFailed={issues.isFetchNextPageError}
            emptyState={
              issues.isPending || changingSearch ? (
                <LoadingStatus>Loading sync issues…</LoadingStatus>
              ) : issues.isError ? (
                <ResourceLoadError
                  message={issues.error.message}
                  onRetry={() => void issues.refetch()}
                />
              ) : query ? (
                <div className='flex min-h-0 flex-1 flex-col [overflow-wrap:anywhere]'>
                  <ResourceNoResults
                    search={query}
                    filterCount={0}
                    searchScope={`Searched ${ISSUE_CATEGORY_LABELS[category].toLowerCase()}.`}
                    onClear={() => setSearch('')}
                  />
                </div>
              ) : (
                <EmptyState
                  title='No issues in this category'
                  description='The last sync read every account here as the source gave it.'
                />
              )
            }
          />
        </>
      )}
    </Resource>
  )
}
