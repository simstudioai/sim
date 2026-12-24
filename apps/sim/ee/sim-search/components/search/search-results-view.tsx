import type { ReactNode } from 'react'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type { SearchResource } from '@/lib/mothership/generated/resources'
import { OrganizationLanding } from '@/app/o/[organizationId]/components/organization-landing'
import { HomeSections } from '@/app/o/[organizationId]/home/components/home-sections'
import {
  CustomizeHomeMenu,
  useHomeWidgetChoices,
} from '@/app/o/[organizationId]/home/components/home-widgets'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import { KnowledgeSearchResults } from '@/app/workspace/[workspaceId]/home/components/knowledge-search-results'
import { SourceOpenSurfaceProvider } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'

interface SearchResultsViewProps {
  composer: ReactNode
  /** Home's top bar: the mode tabs and New search. */
  header?: ReactNode
  firstName?: string
  query: string
  onSummarize?: (message: string, filters: WorkspaceSearchFilters) => void
  onAskAssistant?: (query: string, filters: WorkspaceSearchFilters) => void
  onSearchChange?: (search: SearchResource) => void
  onClearSearch?: () => void
}

/**
 * Home's Search mode, in Home's frame: the greeting over the field, then Home's sections, or the
 * results once there is a query. Results hang from the field's left edge.
 * Its results and the recents under the field both count opens toward the `search` surface.
 */
export function SearchResultsView({
  composer,
  header,
  firstName,
  query,
  onSummarize,
  onAskAssistant,
  onSearchChange,
  onClearSearch,
}: SearchResultsViewProps) {
  const { organization } = useOrganizationContext()
  const hasQuery = Boolean(query.trim())
  const widgetChoices = useHomeWidgetChoices(!hasQuery)
  return (
    <SourceOpenSurfaceProvider surface='search'>
      <OrganizationLanding
        firstName={firstName}
        header={header}
        action={hasQuery ? undefined : <CustomizeHomeMenu choices={widgetChoices} />}
      >
        {composer}
        {hasQuery ? (
          <div className='mt-4'>
            <KnowledgeSearchResults
              scope={{ kind: 'organization', organizationId: organization.id }}
              query={query}
              onSummarize={onSummarize}
              onAskAssistant={onAskAssistant}
              onSearchChange={onSearchChange}
              onClearSearch={onClearSearch}
            />
          </div>
        ) : (
          <HomeSections widgets={widgetChoices} />
        )}
      </OrganizationLanding>
    </SourceOpenSurfaceProvider>
  )
}
