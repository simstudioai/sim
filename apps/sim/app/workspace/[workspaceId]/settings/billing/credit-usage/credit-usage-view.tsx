'use client'

import { useState } from 'react'
import { Badge, cn, type ComboboxOption, EmptyLine, toast } from '@sim/emcn'
import { Download } from '@sim/emcn/icons'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsListPagination } from '@/components/settings/settings-list-pagination'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { SettingsRow } from '@/components/settings/settings-row'
import { SettingsSection } from '@/components/settings/settings-section'
import { leaveToSettingsPage } from '@/components/settings/use-settings-browser-navigation'
import { isBlockingQueryError, readableData } from '@/lib/api/client/errors'
import type { UsageLogPeriod } from '@/lib/api/contracts/user'
import { formatApportionedCreditCost, formatCreditsLabel } from '@/lib/billing/credits/conversion'
import { BILLING_USAGE_LOG_SOURCE_LABELS } from '@/lib/billing/usage-sources'
import { saveBlob } from '@/lib/uploads/client/download'
import { DateRangeFilter } from '@/app/workspace/[workspaceId]/components/date-range-filter'
import {
  creditUsageParsers,
  creditUsageUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/billing/credit-usage/search-params'
import { ActivityLog } from '@/app/workspace/[workspaceId]/settings/components/activity-log'
import { useUsageLogs } from '@/hooks/queries/usage-logs'

const PERIOD_OPTIONS: ComboboxOption[] = [
  { value: 'all', label: 'All time' },
  { value: '1d', label: 'Past 24 hours' },
  { value: '7d', label: 'Past 7 days' },
  { value: '30d', label: 'Past 30 days' },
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
  const [exporting, setExporting] = useState(false)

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

    setExporting(true)
    try {
      // boundary-raw-fetch: downloads a CSV blob and reads a response header before saving — a plain anchor navigation can't do either
      const response = await fetch(`/api/users/me/usage-logs/export?${params.toString()}`)
      if (!response.ok) {
        toast.error("Couldn't export credit usage")
        return
      }
      if (response.headers.get('X-Export-Truncated') === '1') {
        toast.warning('Export cut short', {
          description: 'Narrow the date range to export everything',
        })
      }

      saveBlob(
        await response.blob(),
        `credit-usage-${period}-${new Date().toISOString().slice(0, 10)}.csv`
      )
    } catch {
      toast.error("Couldn't export credit usage")
    } finally {
      setExporting(false)
    }
  }

  const usageLogs = useUsageLogs({
    period,
    startDate: period === 'custom' ? startDate || undefined : undefined,
    endDate: period === 'custom' ? endDate || undefined : undefined,
  })
  const { error, isLoading, isPlaceholderData, isFetchNextPageError } = usageLogs
  const loadBlocked = isBlockingQueryError(usageLogs)
  const data = readableData(usageLogs)

  const logs = data?.pages.flatMap((page) => page.logs) ?? []
  const totalCredits = data?.pages[0]?.summary.totalCredits

  return (
    <SettingsPanel
      back={{ onSelect: () => leaveToSettingsPage(router, backHref) }}
      actions={[
        {
          id: 'export',
          label: exporting ? 'Exporting…' : 'Export',
          icon: Download,
          onSelect: () => void handleExport(),
          disabled: exporting || logs.length === 0 || isPlaceholderData,
          disabledReason: exporting
            ? 'Export in progress'
            : isLoading || loadBlocked || isPlaceholderData
              ? "Credit usage hasn't loaded"
              : logs.length === 0
                ? 'No usage to export'
                : undefined,
        },
      ]}
      title='Credit usage'
    >
      <SettingsSection label='Summary'>
        <SettingsRow label='Time range'>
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
        <QueryLoadError query={usageLogs} fallback="Couldn't load credit usage" />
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
          <SettingsListPagination {...usageLogs} fallback="Couldn't load more credit usage" />
        </div>
      )}
    </SettingsPanel>
  )
}
