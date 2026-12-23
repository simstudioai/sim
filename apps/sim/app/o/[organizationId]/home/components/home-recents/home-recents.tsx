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
import { ResourceLoadError } from '@/components/resource-states'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import {
  organizationHomeParsers,
  organizationHomeUrlKeys,
} from '@/app/o/[organizationId]/home/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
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

interface RecentLinkProps {
  source: ViewedSearchSource
}

function RecentLink({ source }: RecentLinkProps) {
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

interface HomeRecentsProps {
  /** Reruns a search; by default in this Home's Search mode. */
  onSearch?: (query: string) => void
}

/**
 * Recents: the documents the viewer last opened and the searches they last ran, newest first, in
 * one scrolling row under the composer in every Home mode and on workspace Home. A search reruns in
 * Search mode. Shown only where the viewer can search the organization, and not at all until the
 * history loads or while it holds nothing: Recents tracks searches and opened documents, not chats
 * or workflows, so an empty line under a workspace full of them would read as wrong.
 */
export function HomeRecents({ onSearch }: HomeRecentsProps) {
  const {
    organization,
    searchAccess,
    viewer: { userId },
  } = useOrganizationContext()
  const history = useSearchHistory(searchAccess.memberScoped ? organization.id : undefined, userId)
  const clear = useClearSearchHistory(organization.id, userId)
  const { recordQuery } = useSearchHistoryActions()
  const [, setParams] = useQueryStates(organizationHomeParsers, organizationHomeUrlKeys)
  const rowRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(rowRef, { axis: 'x' })
  if (!searchAccess.memberScoped || history.isPending) return null
  // A refused revalidation may mean access was revoked, so cached private history is dropped too.
  const data = isBlockingQueryError(history) ? undefined : history.data
  const recents: Recent[] = [
    ...(data?.sources ?? []).map(({ viewedAt, ...source }): Recent => ({
      kind: 'source',
      at: viewedAt,
      source,
    })),
    ...(data?.queries ?? []).map(({ searchedAt, query }): Recent => ({
      kind: 'query',
      at: searchedAt,
      query,
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  const loadError = history.error && (
    <ResourceLoadError
      message="Couldn't load recents"
      isRetrying={history.isFetching}
      onRetry={() => void history.refetch()}
    />
  )
  if (recents.length === 0) return loadError
  const search = (query: string) => {
    recordQuery(query)
    if (onSearch) onSearch(query)
    else void setParams({ mode: 'search', q: query }, { history: 'push' })
  }
  return (
    <div className='mt-8'>
      <Section
        label='Recents'
        empty={null}
        actions={
          <Chip
            disabled={clear.isPending}
            onClick={() =>
              clear.mutate(undefined, {
                onError: (error) =>
                  toast.error("Couldn't clear recents", {
                    description: getUserFacingErrorMessage(error, ''),
                  }),
              })
            }
          >
            Clear
          </Chip>
        }
      >
        {loadError}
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
      </Section>
    </div>
  )
}
