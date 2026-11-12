'use client'

import { formatDateTime } from '@sim/utils/formatting'
import { parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs'
import {
  type UsageLogEntry,
  type UsageLogPeriod,
  usageLogPeriodSchema,
} from '@/lib/api/contracts/user'
import { formatApportionedCreditCost, formatCreditsLabel } from '@/lib/billing/credits/conversion'
import { BILLING_USAGE_LOG_SOURCE_LABELS } from '@/lib/billing/usage-sources'
import { downloadCsvExport } from '@/app/(product)/_lib/data/csv-export'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { loadMoreOf, queryView } from '@/app/(product)/_lib/shared/query-view'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import { useUsageLogs, useUsageSummary } from '@/hooks/queries/usage-logs'

/** The legacy page's query keys; `period` shares its literals with the API contract. */
const creditUsageParsers = {
  period: parseAsStringLiteral(usageLogPeriodSchema.options).withDefault('30d'),
  startDate: parseAsString,
  endDate: parseAsString,
} as const

const creditUsageUrlKeys = {
  history: 'replace',
  shallow: true,
  clearOnDefault: true,
} as const

const PERIOD_OPTIONS = [
  { value: '1d', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom range' },
] as const satisfies readonly { value: UsageLogPeriod; label: string }[]

/** Workflow rows name the workflow; everything else uses the plain source label. */
function rowLabel(log: UsageLogEntry): string {
  if (log.source === 'workflow' && log.workflowName) return `Workflow: ${log.workflowName}`
  return BILLING_USAGE_LOG_SOURCE_LABELS[log.source]
}

/** The Subscription glance: the viewer's credits over the last 30 days. */
export function useCreditUsageSummary() {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const summary = useUsageSummary('30d')
  return {
    ...queryView(summary),
    total: formatCreditsLabel(summary.data ?? 0),
    href: hrefFor(surfaceHref(scope, '/settings/billing/credit-usage')),
  }
}

/** Every credit-consuming event behind the viewer's usage, filtered by the URL's period. */
export function useCreditUsageLog() {
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const [{ period, startDate, endDate }, setFilters] = useQueryStates(
    creditUsageParsers,
    creditUsageUrlKeys
  )
  const custom = period === 'custom'
  const logs = useUsageLogs({
    period,
    startDate: custom ? startDate || undefined : undefined,
    endDate: custom ? endDate || undefined : undefined,
  })
  const total = logs.data?.pages[0]?.summary.totalCredits
  return {
    backHref: hrefFor(surfaceHref(scope, '/settings/billing')),
    periodOptions: PERIOD_OPTIONS,
    period,
    range: custom && startDate && endDate ? { start: startDate, end: endDate } : null,
    selectPeriod: (value: string) => {
      const next = PERIOD_OPTIONS.find((option) => option.value === value)
      if (next && next.value !== 'custom')
        void setFilters({ period: next.value, startDate: null, endDate: null })
    },
    applyRange: (start: string, end: string) =>
      void setFilters({ period: 'custom', startDate: start, endDate: end }),
    pending: logs.isLoading,
    failed: logs.isError && logs.data === undefined,
    dimmed: logs.isPlaceholderData,
    retry: () => void logs.refetch(),
    total: total === undefined ? null : formatCreditsLabel(total),
    rows: (logs.data?.pages.flatMap((page) => page.logs) ?? []).map((log) => ({
      id: log.id,
      when: formatDateTime(new Date(log.createdAt)),
      label: rowLabel(log),
      credits: formatApportionedCreditCost(log.creditCost, log.hasCost),
    })),
    loadMore: loadMoreOf(logs, 'Failed to load more usage'),
    exportCsv: () =>
      exportCreditUsageCsv(period, custom ? startDate : null, custom ? endDate : null),
  }
}

/** Downloads a CSV of every log matching the filter. */
function exportCreditUsageCsv(
  period: UsageLogPeriod,
  startDate: string | null,
  endDate: string | null
): Promise<void> {
  const params = new URLSearchParams({ period })
  if (startDate) params.set('startDate', startDate)
  if (endDate) params.set('endDate', endDate)
  return downloadCsvExport({
    url: `/api/users/me/usage-logs/export?${params}`,
    filename: `credit-usage-${period}-${new Date().toISOString().slice(0, 10)}.csv`,
    failure: 'Failed to export usage logs',
  })
}
