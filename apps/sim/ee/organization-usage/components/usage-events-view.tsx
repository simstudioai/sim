'use client'

import { ActivityRow, cn } from '@sim/emcn'
import { ArrowLeft } from '@sim/emcn/icons'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import type { OrganizationUsageEvent } from '@/lib/api/contracts/organization-usage'
import { formatApportionedCreditCost } from '@/lib/billing/credits/conversion'
import {
  BILLING_USAGE_LOG_SOURCE_LABELS,
  type InternalUsageLogSource,
  toBillingUsageLogSource,
} from '@/lib/billing/usage-sources'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import { useOrganizationUsageEvents } from '@/hooks/queries/organization-usage'

/** A workflow row names its workflow; everything else reads as its product surface. */
function eventLabel(event: OrganizationUsageEvent): string {
  if (event.source === 'workflow' && event.workflowName) return `Workflow: ${event.workflowName}`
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
  const {
    data,
    error,
    isLoading,
    isFetching,
    isPlaceholderData,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    refetch,
  } = useOrganizationUsageEvents(organizationId, window)

  const events = data?.pages.flatMap((page) => page.events) ?? []

  return (
    <SettingsPanel
      back={{ text: 'Insights', icon: ArrowLeft, onSelect: () => router.push(backHref) }}
      title='Usage events'
    >
      {isLoading ? null : error && !data ? (
        <SettingsQueryErrorState
          error={error}
          fallback='Failed to load usage events'
          isRetrying={isFetching}
          onRetry={() => void refetch()}
        />
      ) : (
        <div
          className={cn(
            'flex flex-col gap-2',
            isPlaceholderData && 'opacity-50 transition-opacity'
          )}
        >
          <SettingsList title='Events' empty='No usage in this period'>
            {events.map((event) => (
              <ActivityRow
                key={event.id}
                readOnly
                density='comfortable'
                title={eventLabel(event)}
                detail={[formatDateTime(new Date(event.createdAt)), event.description]
                  .filter(Boolean)
                  .join(' · ')}
                textMetadata={
                  <span className='tabular-nums'>
                    {formatApportionedCreditCost(event.credits, event.hasCost)}
                  </span>
                }
              />
            ))}
          </SettingsList>
          <SettingsListPagination
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            isFetchNextPageError={isFetchNextPageError}
            error={error}
            fetchNextPage={fetchNextPage}
            fallback='Failed to load more usage events'
          />
        </div>
      )}
    </SettingsPanel>
  )
}
