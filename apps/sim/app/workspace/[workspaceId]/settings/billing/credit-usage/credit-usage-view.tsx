'use client'

import { Badge, cn, type ComboboxOption, EmptyLine, toast } from '@sim/emcn'
import { Download } from '@sim/emcn/icons'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { UsageLogPeriod } from '@/lib/api/contracts/user'
import { formatApportionedCreditCost, formatCreditsLabel } from '@/lib/billing/credits/conversion'
import { BILLING_USAGE_LOG_SOURCE_LABELS } from '@/lib/billing/usage-sources'
import {
  creditUsageParsers,
  creditUsageUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/billing/credit-usage/search-params'
import { ActivityLog } from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import { DateRangeFilter } from '@/app/workspace/[workspaceId]/settings/components/date-range-filter'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUsageLogs } from '@/hooks/queries/usage-logs'

const PERIOD_OPTIONS: ComboboxOption[] = [
  { value: '1d', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
]

interface CreditUsageViewProps {
  backHref?: string
}

export function CreditUsageView({ backHref = '/account/settings/billing' }: CreditUsageViewProps) {
  const router = useRouter()
  const [{ period, startDate, endDate }, setFilters] = useQueryStates(
    creditUsageParsers,
    creditUsageUrlKeys
  )

  /**
   * Downloads a CSV of every log matching the current filter. Fetches rather
   * than navigating a plain anchor to the export URL so the client can read
   * the `X-Export-Truncated` response header and surface it — an anchor
   * navigation has no way to inspect the response before the browser commits
   * to the download.
   */
  const handleExport = async () => {
    const params = new URLSearchParams({ period })
    if (period === 'custom') {
      if (startDate) params.set('startDate', startDate)
      if (endDate) params.set('endDate', endDate)
    }

    // boundary-raw-fetch: downloads a CSV blob and reads a response header before saving — a plain anchor navigation can't do either
    const response = await fetch(`/api/users/me/usage-logs/export?${params.toString()}`).catch(
      () => null
    )
    if (!response?.ok) {
      toast.error("Couldn't export credit usage")
      return
    }
    if (response.headers.get('X-Export-Truncated') === '1') {
      toast.info('Export truncated — narrow the date range to see everything')
    }

    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `credit-usage-${period}-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const usageLogs = useUsageLogs({
    period,
    startDate: period === 'custom' ? startDate || undefined : undefined,
    endDate: period === 'custom' ? endDate || undefined : undefined,
  })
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
  } = usageLogs
  const loadBlocked = isBlockingQueryError(usageLogs)
  const data = loadBlocked ? undefined : usageLogs.data

  const logs = data?.pages.flatMap((page) => page.logs) ?? []
  const totalCredits = data?.pages[0]?.summary.totalCredits

  return (
    <SettingsPanel
      back={{ onSelect: () => leaveToSettingsPage(router, backHref) }}
      actions={[
        {
          label: 'Export',
          icon: Download,
          onSelect: () => void handleExport(),
          disabled: logs.length === 0 || isPlaceholderData,
        },
      ]}
      title='Credit usage'
    >
      <SettingsSection label='Summary'>
        <SettingsRow label='Period'>
          <DateRangeFilter
            options={PERIOD_OPTIONS}
            customValue='custom'
            value={period}
            startDate={startDate ?? undefined}
            endDate={endDate ?? undefined}
            showTime
            onPresetChange={(value) =>
              setFilters({ period: value as UsageLogPeriod, startDate: null, endDate: null })
            }
            onRangeChange={(start, end) =>
              setFilters({ period: 'custom', startDate: start, endDate: end })
            }
          />
        </SettingsRow>
        {!isLoading && !loadBlocked && (
          <SettingsRow label='Total'>
            <span
              className={cn(
                'text-sm text-[var(--text-primary)]',
                isPlaceholderData && 'opacity-50 transition-opacity'
              )}
            >
              {formatCreditsLabel(totalCredits ?? 0)}
            </span>
          </SettingsRow>
        )}
      </SettingsSection>

      {error && (loadBlocked || !isFetchNextPageError) && (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load credit usage"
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
          <SettingsSection label='Usage'>
            <ActivityLog
              entries={logs.map((log) => {
                const sourceLabel = BILLING_USAGE_LOG_SOURCE_LABELS[log.source]
                const workflowName = log.source === 'workflow' ? log.workflowName : null
                return {
                  id: log.id,
                  timestamp: formatDateTime(new Date(log.createdAt)),
                  event: workflowName ? <Badge>{sourceLabel}</Badge> : null,
                  description: workflowName || sourceLabel,
                  actor: formatApportionedCreditCost(log.creditCost, log.hasCost),
                }
              })}
              emptyState={<EmptyLine>No credit usage in this period</EmptyLine>}
            />
          </SettingsSection>
          <SettingsListPagination
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            isFetchNextPageError={isFetchNextPageError}
            error={error}
            fetchNextPage={fetchNextPage}
            fallback="Couldn't load more credit usage"
          />
        </div>
      )}
    </SettingsPanel>
  )
}
