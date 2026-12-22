'use client'

import { useId, useRef } from 'react'
import {
  chipIconSlotClass,
  chipVariants,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeXClass,
  useScrollEdges,
} from '@sim/emcn'
import type { ViewedSearchSource } from '@/lib/api/contracts/knowledge/search-history'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  SourceIcon,
  sourceLabel,
} from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip'
import { useSourceNavigation } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { useSearchHistory } from '@/ee/sim-search/hooks/search-history'

function RecentLink({ source }: { source: ViewedSearchSource }) {
  const navigate = useSourceNavigation(source)
  return (
    <a
      href={source.url}
      target='_blank'
      rel='noopener noreferrer'
      onClick={navigate}
      onAuxClick={navigate}
      className={cn(chipVariants(), 'max-w-60 shrink-0')}
    >
      <span className={chipIconSlotClass}>
        <SourceIcon source={source} />
      </span>
      <OverflowText label={sourceLabel(source)} className='text-sm text-[var(--text-primary)]' />
    </a>
  )
}

/**
 * Recents: the documents the viewer last opened from Search, one scrolling row of links under the
 * composer. Shown only where the viewer can search the organization; its line stays blank while
 * the history loads.
 */
export function HomeRecents() {
  const {
    organization,
    searchAccess,
    viewer: { userId },
  } = useOrganizationContext()
  const history = useSearchHistory(searchAccess.memberScoped ? organization.id : undefined, userId)
  const rowRef = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(rowRef, { axis: 'x' })
  const headingId = useId()
  if (!searchAccess.memberScoped) return null
  const sources = history.data?.sources ?? []
  return (
    <section aria-labelledby={headingId} className='-mx-2 mt-8 flex flex-col gap-2'>
      <h2 id={headingId} className='flex h-5 items-center pl-2 text-sm text-[var(--text-muted)]'>
        Recents
      </h2>
      {history.isError ? (
        <p className='flex h-[30px] items-center px-2 text-sm text-[var(--text-muted)]'>
          Recents could not load.
        </p>
      ) : (
        <div
          ref={rowRef}
          className={cn('flex gap-0.5 overflow-x-auto', scrollFadeXClass)}
          {...scrollFadeAttributes(edges)}
        >
          {sources.map((source) => (
            <RecentLink key={source.url} source={source} />
          ))}
          {history.isSuccess && sources.length === 0 && (
            <p className='flex h-[30px] items-center px-2 text-sm text-[var(--text-primary)]'>
              No recent links
            </p>
          )}
          {history.isPending && <div className='h-[30px]' />}
        </div>
      )}
    </section>
  )
}
