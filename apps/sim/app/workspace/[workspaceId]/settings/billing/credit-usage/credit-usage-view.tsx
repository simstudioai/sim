'use client'

import { useState } from 'react'
import {
  ActivityRow,
  Calendar,
  ChipCombobox,
  cn,
  type ComboboxOption,
  Popover,
  PopoverAnchor,
  PopoverContent,
  toast,
} from '@sim/emcn'
import { ArrowLeft, Download } from '@sim/emcn/icons'
import { formatDateTime } from '@sim/utils/formatting'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import type { UsageLogEntry, UsageLogPeriod } from '@/lib/api/contracts/user'
import { formatApportionedCreditCost, formatCreditsLabel } from '@/lib/billing/credits/conversion'
import { BILLING_USAGE_LOG_SOURCE_LABELS } from '@/lib/billing/usage-sources'
import { formatDateShort } from '@/lib/core/utils/date-display'
import {
  creditUsageParsers,
  creditUsageUrlKeys,
} from '@/app/workspace/[workspaceId]/settings/billing/credit-usage/search-params'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsList } from '@/app/workspace/[workspaceId]/settings/components/settings-list'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsPanel } from '@/app/workspace/[workspaceId]/settings/components/settings-panel'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useUsageLogs } from '@/hooks/queries/usage-logs'

const PERIOD_OPTIONS: ComboboxOption[] = [
  { value: '1d', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
]

/** Workflow-sourced rows name the specific workflow; everything else uses the plain source label. */
function rowLabel(log: UsageLogEntry): string {
  if (log.source === 'workflow' && log.workflowName) return `Workflow: ${log.workflowName}`
  return BILLING_USAGE_LOG_SOURCE_LABELS[log.source]
}

interface CreditUsageViewProps {
  backHref?: string
}

export function CreditUsageView({ backHref = '/account/settings/billing' }: CreditUsageViewProps) {
  const router = useRouter()
  const [{ period, startDate, endDate }, setFilters] = useQueryStates(
    creditUsageParsers,
    creditUsageUrlKeys
  )
  const [datePickerOpen, setDatePickerOpen] = useState(false)

  const handlePeriodChange = (value: string) => {
    if (value === 'custom') {
      setDatePickerOpen(true)
      return
    }
    setFilters({ period: value as UsageLogPeriod, startDate: null, endDate: null })
  }

  const handleDateRangeApply = (nextStart: string, nextEnd: string) => {
    setFilters({ period: 'custom', startDate: nextStart, endDate: nextEnd })
    setDatePickerOpen(false)
  }

  const handleDatePickerCancel = () => {
    setDatePickerOpen(false)
  }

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
    const response = await fetch(`/api/users/me/usage-logs/export?${params.toString()}`)
    if (!response.ok) {
      toast.error('Failed to export credit usage')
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

  const periodDisplayLabel =
    period === 'custom' && startDate && endDate
      ? `${formatDateShort(startDate)} - ${formatDateShort(endDate)}`
      : (PERIOD_OPTIONS.find((option) => option.value === period)?.label ?? 'Last 30 days')

  const {
    data,
    error,
    isLoading,
    isError,
    isFetching,
    isPlaceholderData,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
    refetch,
  } = useUsageLogs({
    period,
    startDate: period === 'custom' ? startDate || undefined : undefined,
    endDate: period === 'custom' ? endDate || undefined : undefined,
  })

  const logs = data?.pages.flatMap((page) => page.logs) ?? []
  const totalCredits = data?.pages[0]?.summary.totalCredits
  const hasBlockingError = isError && data === undefined
  const totalCreditsLabel = isLoading
    ? '—'
    : hasBlockingError
      ? 'Unavailable'
      : isPlaceholderData
        ? 'Updating…'
        : formatCreditsLabel(totalCredits ?? 0)

  return (
    <SettingsPanel
      back={{
        text: 'Subscription',
        icon: ArrowLeft,
        onSelect: () => router.push(backHref),
      }}
      actions={[
        {
          text: 'Export',
          icon: Download,
          onSelect: () => void handleExport(),
          disabled: logs.length === 0 || isPlaceholderData,
        },
      ]}
      title='Credit usage'
      description='Each event that used credits.'
    >
      <SettingsSection label='Summary'>
        <SettingsRow label='Total' description={totalCreditsLabel}>
          <div className='relative'>
            <ChipCombobox
              options={PERIOD_OPTIONS}
              value={period}
              onChange={handlePeriodChange}
              overlayContent={
                <span className='truncate text-[var(--text-primary)]'>{periodDisplayLabel}</span>
              }
            />
            <Popover
              open={datePickerOpen}
              onOpenChange={(isOpen) => {
                if (!isOpen) handleDatePickerCancel()
              }}
            >
              <PopoverAnchor className='pointer-events-none absolute inset-0' />
              <PopoverContent align='start' sideOffset={4} className='w-auto p-0'>
                <Calendar
                  mode='range'
                  showTime
                  startDate={startDate ?? undefined}
                  endDate={endDate ?? undefined}
                  onRangeChange={handleDateRangeApply}
                  onCancel={handleDatePickerCancel}
                />
              </PopoverContent>
            </Popover>
          </div>
        </SettingsRow>
      </SettingsSection>

      {isLoading ? null : hasBlockingError ? (
        <SettingsQueryErrorState
          error={error}
          fallback="Couldn't load credit usage"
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
          <SettingsList title='Usage' empty='No credit usage in this period'>
            {logs.map((log) => (
              <ActivityRow
                key={log.id}
                readOnly
                density='comfortable'
                title={rowLabel(log)}
                detail={formatDateTime(new Date(log.createdAt))}
                textMetadata={formatApportionedCreditCost(log.creditCost, log.hasCost)}
              />
            ))}
          </SettingsList>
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
