'use client'

import { useRef } from 'react'
import {
  Chip,
  chipIconSlotClass,
  chipVariants,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeXClass,
  Section,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import { Clock } from '@sim/emcn/icons'
import { useQueryStates } from 'nuqs'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  organizationSearchParsers,
  organizationSearchUrlKeys,
} from '@/app/o/[organizationId]/search/search-params'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import {
  SourceIcon,
  sourceLabel,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip'
import {
  useSearchHistoryActions,
  useSourceNavigation,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { useClearSearchHistory, useSearchHistory } from '@/hooks/queries/search-history'

const RECENT_CLASS = 'max-w-60 shrink-0'

function RecentLink({ source }: { source: ViewedSearchSource }) {
  const navigate = useSourceNavigation(source)
  return (
    <a
      href={source.url}
      target='_blank'
      rel='noopener noreferrer'
      onClick={navigate}
      onAuxClick={navigate}
      className={cn(chipVariants(), RECENT_CLASS)}
    >
      <span className={chipIconSlotClass}>
        <SourceIcon source={source} />
      </span>
      <OverflowText label={sourceLabel(source)} className='text-sm text-[var(--text-primary)]' />
    </a>
  )
}

type Recent =
  | { kind: 'source'; at: string; source: ViewedSearchSource }
  | { kind: 'query'; at: string; query: string }

/**
 * Recents: the documents the viewer last opened and the searches they last ran, newest first, in
 * one scrolling row under the composer in every Home mode. A search reruns in Search mode. Shown
 * only where the viewer can search the organization, and not at all until the history loads.
 */
export function HomeRecents() {
  const {
    organization,
    searchAccess,
    viewer: { userId },
  } = useOrganizationContext()
  const history = useSearchHistory(searchAccess.memberScoped ? organization.id : undefined, userId)
  const clear = useClearSearchHistory(organization.id, userId)
  const { recordQuery } = useSearchHistoryActions()
  const [, setParams] = useQueryStates(organizationSearchParsers, organizationSearchUrlKeys)
  const rowRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(rowRef, { axis: 'x' })
  if (!searchAccess.memberScoped || history.isPending) return null
  const recents: Recent[] = [
    ...(history.data?.sources ?? []).map(({ viewedAt, ...source }): Recent => ({
      kind: 'source',
      at: viewedAt,
      source,
    })),
    ...(history.data?.queries ?? []).map(({ searchedAt, query }): Recent => ({
      kind: 'query',
      at: searchedAt,
      query,
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  const search = (query: string) => {
    recordQuery(query)
    void setParams({ mode: 'search', q: query }, { history: 'push' })
  }
  return (
    <div className='-mx-2 mt-8'>
      <Section
        label='Recents'
        size='default'
        empty='No recent activity'
        actions={
          recents.length > 0 && (
            <Chip
              disabled={clear.isPending}
              onClick={() =>
                clear.mutate(undefined, { onError: (error) => toast.error(error.message) })
              }
            >
              Clear
            </Chip>
          )
        }
      >
        {history.isError ? (
          <ResourceLoadError
            message='Recents could not load'
            isRetrying={history.isFetching}
            onRetry={() => void history.refetch()}
          />
        ) : recents.length > 0 ? (
          <div
            ref={rowRef}
            className={cn('flex gap-0.5 overflow-x-auto', scrollFadeXClass)}
            {...scrollFadeAttributes(edges)}
          >
            {recents.map((recent) =>
              recent.kind === 'source' ? (
                <RecentLink key={`source:${recent.source.url}`} source={recent.source} />
              ) : (
                <Chip
                  key={`query:${recent.query}`}
                  leftIcon={Clock}
                  className={RECENT_CLASS}
                  onClick={() => search(recent.query)}
                >
                  {recent.query}
                </Chip>
              )
            )}
          </div>
        ) : null}
      </Section>
    </div>
  )
}
