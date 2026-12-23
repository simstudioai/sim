'use client'

import { Badge, cn, EmptyLine } from '@sim/emcn'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { OrganizationUsageEvent } from '@/lib/api/contracts/organization-usage'
import { formatApportionedCreditCost } from '@/lib/billing/credits/conversion'
import {
  BILLING_USAGE_LOG_SOURCE_LABELS,
  type InternalUsageLogSource,
  toBillingUsageLogSource,
} from '@/lib/billing/usage-sources'
import { ActivityLog } from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import { useOrganizationUsageEvents } from '@/hooks/queries/organization-usage'

/** The product surface an event was charged to. */
function sourceLabel(event: OrganizationUsageEvent): string {
  return BILLING_USAGE_LOG_SOURCE_LABELS[
    toBillingUsageLogSource(event.source as InternalUsageLogSource)
  ]
}

interface UsageEventsViewProps {
  organizationId: string
  backHref: string
}

/**
 * The organization's raw ledger.
 *
 * A drill-down rather than a section on the usage panel, mirroring how Billing puts
 * credit usage behind a link: the panel answers whether spend is healthy, this
 * answers what a specific charge was.
 */
export function UsageEventsView({ organizationId, backHref }: UsageEventsViewProps) {
  const router = useRouter()
  const { window } = useUsageWindow()
  const usageEvents = useOrganizationUsageEvents(organizationId, window)
  const {
    error,
    isLoading,
    isFetching,
    isPlaceholderData,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    refetch,
  } = usageEvents
  const loadBlocked = isBlockingQueryError(usageEvents)
  const data = loadBlocked ? undefined : usageEvents.data

  const events = data?.pages.flatMap((page) => page.events) ?? []

  return (
    <SettingsPanel
      back={{ onSelect: () => leaveToSettingsPage(router, backHref) }}
      title='Usage events'
    >
      {error && (loadBlocked || !isFetchNextPageError) && (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load usage events"
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}
      {isLoading || loadBlocked ? null : (
        <div
          className={cn(
            'flex flex-col gap-2',
            isPlaceholderData && 'opacity-50 transition-opacity'
          )}
        >
          <SettingsSection label='Events'>
            <ActivityLog
              entries={events.map((event) => ({
                id: event.id,
                timestamp: formatDateTime(new Date(event.createdAt)),
                event: <Badge>{sourceLabel(event)}</Badge>,
                /** The badge names the source; a workflow row adds which workflow. */
                description: [
                  event.source === 'workflow' ? event.workflowName : null,
                  event.description,
                ]
                  .filter(Boolean)
                  .join(' · '),
                actor: formatApportionedCreditCost(event.credits, event.hasCost),
              }))}
              emptyState={<EmptyLine>No usage in this period</EmptyLine>}
            />
          </SettingsSection>
          <SettingsListPagination
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            isFetchNextPageError={isFetchNextPageError}
            error={error}
            fetchNextPage={fetchNextPage}
            fallback="Couldn't load more usage events"
          />
        </div>
      )}
    </SettingsPanel>
  )
}
