import { type ReactNode, useRef } from 'react'
import {
  cn,
  overflowFadeSizeClass,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type { SearchResource } from '@/lib/mothership/generated/resources'
import { OrganizationLanding } from '@/app/o/[organizationId]/components/organization-landing'
import { READING_COLUMN_CLASS } from '@/app/o/[organizationId]/components/reading-column'
import { GetStarted } from '@/app/o/[organizationId]/home/components/get-started/get-started'
import { HomeRecents } from '@/app/o/[organizationId]/home/components/home-recents'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { KnowledgeSearchResults } from '@/app/workspace/[workspaceId]/home/components/knowledge-search-results'
import { SourceOpenSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import {
  SIDEBAR_DIVIDER_PAD_ABOVE_CLASS,
  SIDEBAR_DIVIDER_PAD_BELOW_CLASS,
} from '@/app/workspace/[workspaceId]/w/components/sidebar/constants'

interface SearchResultsViewProps {
  composer: ReactNode
  firstName?: string
  query: string
  onSummarize?: (message: string, filters: WorkspaceSearchFilters) => void
  onAskAssistant?: (query: string, filters: WorkspaceSearchFilters) => void
  onSearchChange?: (search: SearchResource) => void
}

/**
 * Home's Search mode: the Home landing around the field, then the field docked over its results.
 * Its results and the recents under the field both count opens toward the `search` surface.
 */
export function SearchResultsView({
  composer,
  firstName,
  query,
  onSummarize,
  onAskAssistant,
  onSearchChange,
}: SearchResultsViewProps) {
  const { organization } = useOrganizationContext()
  const scope = { kind: 'organization' as const, organizationId: organization.id }
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const scrollContentRef = useRef<HTMLDivElement>(null)
  const searching = query.trim().length > 0
  const scrollEdges = useScrollEdges(scrollContainerRef, {
    contentRef: scrollContentRef,
    enabled: searching,
  })
  return (
    <SourceOpenSurfaceProvider surface='search'>
      <div className='flex h-full min-h-0 flex-col bg-[var(--bg)]'>
        {searching ? (
          <>
            <div
              className={cn(READING_COLUMN_CLASS, SIDEBAR_DIVIDER_PAD_ABOVE_CLASS, 'shrink-0 pt-8')}
            >
              {composer}
            </div>
            <div
              ref={scrollContainerRef}
              className={cn(
                SIDEBAR_DIVIDER_PAD_BELOW_CLASS,
                SIDEBAR_DIVIDER_PAD_ABOVE_CLASS,
                scrollFadeClass,
                overflowFadeSizeClass,
                'min-h-0 flex-1 [scrollbar-gutter:stable_both-edges] overflow-y-auto'
              )}
              {...scrollFadeAttributes(scrollEdges)}
            >
              {/* The rows carry their own `px-2`; this gutter brings each row's mark under the
                field's own search glyph, so results read as a column hanging from the field. */}
              <div ref={scrollContentRef} className={cn(READING_COLUMN_CLASS, 'px-8')}>
                <KnowledgeSearchResults
                  scope={scope}
                  query={query}
                  onSummarize={onSummarize}
                  onAskAssistant={onAskAssistant}
                  onSearchChange={onSearchChange}
                />
              </div>
            </div>
          </>
        ) : (
          <OrganizationLanding firstName={firstName}>
            {composer}
            <GetStarted />
            <HomeRecents />
          </OrganizationLanding>
        )}
      </div>
    </SourceOpenSurfaceProvider>
  )
}
