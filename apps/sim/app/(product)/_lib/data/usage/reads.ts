'use client'

import { useMemo } from 'react'
import { formatDateTime } from '@sim/utils/formatting'
import { isApiClientError } from '@/lib/api/client/errors'
import {
  MAX_CUSTOM_RANGE_DAYS,
  USAGE_WINDOW_PRESETS,
  type UsageBreakdownDimension,
} from '@/lib/api/contracts/organization-usage'
import {
  ACTIVITY_MAX_PAGE,
  type ActivityDimension,
  type ActivitySort,
} from '@/lib/billing/core/organization-activity'
import { formatApportionedCreditCost } from '@/lib/billing/credits/conversion'
import { toast } from '@/lib/toast/sink'
import { downloadCsvExport } from '@/app/(product)/_lib/data/csv-export'
import { surfaceHref } from '@/app/(product)/_lib/data/organization-model'
import { usePlatformHref } from '@/app/(product)/_lib/platform-href'
import { LOCALE } from '@/app/(product)/_lib/shared/time'
import { dayLabel, formatDurationMs, toCreditChart } from '@/app/(product)/_lib/shared/usage'
import { useSurfaceScope } from '@/app/(product)/_lib/surface-scope'
import {
  COLLAPSED_ROW_COUNT,
  EXPANDED_ROW_COUNT,
  PERIOD_LABELS,
  type UsageTab,
} from '@/ee/organization-usage/constants'
import { formatRate, usageEventLabel } from '@/ee/organization-usage/format'
import { isUsableCustomRange, useUsageWindow } from '@/ee/organization-usage/hooks/use-usage-window'
import { serializeOrganizationUsageParams } from '@/ee/organization-usage/search-params'
import {
  useOrganizationActivityBreakdown,
  useOrganizationActivitySummary,
} from '@/hooks/queries/organization-activity'
import {
  useOrganizationUsageBreakdown,
  useOrganizationUsageCalendar,
  useOrganizationUsageEvents,
  useOrganizationUsageOverview,
} from '@/hooks/queries/organization-usage'
import type { OrganizationUsageWindowKey } from '@/hooks/queries/utils/organization-usage-keys'

const PERIOD_OPTIONS = USAGE_WINDOW_PRESETS.map((preset) => PERIOD_LABELS[preset])

/** The window, tab and drill-down the URL holds, in the legacy page's keys. */
export function useUsageView() {
  const view = useUsageWindow()
  const hrefFor = usePlatformHref()
  const scope = useSurfaceScope()
  const { setState } = view
  return {
    ...view,
    periodOptions: PERIOD_OPTIONS,
    /** The period option that opens a custom range. */
    customPeriod: PERIOD_LABELS.custom,
    eventsHref: usageWindowHref(hrefFor(surfaceHref(scope, '/settings/usage/events')), view.window),
    backHref: usageWindowHref(hrefFor(surfaceHref(scope, '/settings/usage')), view.window),
    auditLogsHref: (workspaceId: string) =>
      serializeOrganizationUsageParams(hrefFor(surfaceHref(scope, '/settings/audit-logs')), {
        workspace: workspaceId,
      }),
    selectTab: (tab: UsageTab) =>
      void setState({
        tab,
        workspace: null,
        expanded: null,
        activityPage: 0,
        adoptionPage: 0,
      }),
    /** Whether the viewer chose a custom range, which has no dates until they pick some. */
    selectPeriod: (label: string): boolean => {
      const next = USAGE_WINDOW_PRESETS.find((item) => PERIOD_LABELS[item] === label)
      if (!next || next === 'custom') return next === 'custom'
      void setState({
        preset: next,
        startDate: null,
        endDate: null,
        activityPage: 0,
        adoptionPage: 0,
      })
      return false
    },
    /** The server's own rule for a custom range, so a range it would refuse is never applied. */
    applyRange: (start: string, end: string) => {
      if (!isUsableCustomRange(start, end)) {
        toast.error(`Select a range of ${MAX_CUSTOM_RANGE_DAYS} days or fewer`)
        return false
      }
      void setState({
        preset: 'custom',
        startDate: start,
        endDate: end,
        activityPage: 0,
        adoptionPage: 0,
      })
      return true
    },
    currentPeriod: PERIOD_LABELS[view.preset],
  }
}

export function useUsageOverview(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  options: { enabled: boolean; workspaceId?: string }
) {
  const query = useOrganizationUsageOverview(organizationId, window, options)
  const chart = useMemo(() => toCreditChart(query.data, query.isError), [query.data, query.isError])
  return {
    data: query.data,
    loading: query.isLoading,
    failed: query.isError,
    dimmed: query.isPlaceholderData,
    retry: () => void query.refetch(),
    chart,
  }
}

/** One ranked list. `expanded` asks the API for its ceiling of rows. */
export function useUsageBreakdown(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  dimension: UsageBreakdownDimension,
  options: { enabled: boolean; expanded?: boolean; workspaceId?: string }
) {
  const query = useOrganizationUsageBreakdown(organizationId, window, dimension, {
    enabled: options.enabled,
    limit: options.expanded ? EXPANDED_ROW_COUNT : COLLAPSED_ROW_COUNT,
    workspaceId: options.workspaceId,
  })
  return {
    data: query.data,
    loading: query.isLoading,
    failed: query.isError,
    dimmed: query.isPlaceholderData,
    retry: () => void query.refetch(),
  }
}

export type UsageList = ReturnType<typeof useUsageBreakdown>

export function useUsageCalendar(organizationId: string, timezone: string, workspaceId?: string) {
  const calendar = useOrganizationUsageCalendar(organizationId, timezone, workspaceId)
  return {
    days: calendar.data?.days,
    failed: calendar.isError,
    retry: () => void calendar.refetch(),
  }
}

export function useActivitySummary(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  workspaceId?: string
) {
  const query = useOrganizationActivitySummary(organizationId, window, { workspaceId })
  const totals = query.data?.totals
  const failed = query.isError
  const { outcomeBars, chatPoints } = useMemo(() => {
    const series = query.data?.series ?? []
    return {
      outcomeBars: series.map((point) => ({
        label: dayLabel(point.timestamp),
        values: [
          point.completed,
          point.failed,
          Math.max(0, point.workflowRuns - point.completed - point.failed),
        ],
      })),
      chatPoints: series.map((point) => ({
        label: dayLabel(point.timestamp),
        value: point.chatRuns,
      })),
    }
  }, [query.data])
  return {
    pending: query.isPending,
    failed,
    retry: () => void query.refetch(),
    unavailable: isApiClientError(query.error) && query.error.status === 404,
    workspaceName: query.data?.workspace?.name,
    metrics: [
      {
        label: 'Workflow runs',
        value: totals?.workflowRuns.toLocaleString(LOCALE) ?? '—',
        description: 'Retained executions, grouped by start date.',
      },
      {
        label: 'Chat runs',
        value: totals?.chatRuns.toLocaleString(LOCALE) ?? '—',
        description: 'Recorded executions in organization chats. Continuations count once.',
      },
      {
        label: 'Chat members',
        value: totals?.chatMembers.toLocaleString(LOCALE) ?? '—',
        description: 'Members with recorded chat runs in this period.',
      },
      {
        label: 'Failure rate',
        value: formatRate(totals?.failureRate ?? null),
        description: 'Failed workflows as a share of completed and failed workflows.',
      },
      {
        label: 'Avg. duration',
        value: formatDurationMs(totals?.averageDurationMs ?? null),
        description: 'Completed and failed workflows with a recorded duration.',
      },
    ],
    outcomeSeries: ['Completed', 'Failed', 'Other'],
    outcomeBars,
    chatPoints,
  }
}

export function useActivityBreakdown(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  dimension: ActivityDimension,
  sort: ActivitySort,
  page: number,
  workspaceId?: string
) {
  const query = useOrganizationActivityBreakdown(organizationId, window, dimension, sort, page, {
    workspaceId,
  })
  return {
    rows: query.data?.rows.map((row) => ({
      ...row,
      failureRateLabel: formatRate(row.failureRate),
    })),
    hasMore: Boolean(query.data?.hasMore),
    failed: query.isError,
    loading: query.isLoading,
    retry: () => void query.refetch(),
    maxPage: ACTIVITY_MAX_PAGE,
  }
}

export function useUsageEvents(organizationId: string, window: OrganizationUsageWindowKey) {
  const events = useOrganizationUsageEvents(organizationId, window)
  return {
    pending: events.isLoading,
    failed: events.isError,
    dimmed: events.isPlaceholderData,
    retry: () => void events.refetch(),
    rows: (events.data?.pages.flatMap((page) => page.events) ?? []).map((event) => ({
      id: event.id,
      when: formatDateTime(new Date(event.createdAt)),
      label: usageEventLabel(event),
      description: event.description,
      credits: formatApportionedCreditCost(event.credits, event.hasCost),
    })),
    loadMore: {
      hasMore: events.hasNextPage && !events.isPlaceholderData,
      loading: events.isFetchingNextPage,
      error: events.isFetchNextPageError ? 'Failed to load more usage events' : undefined,
      onLoadMore: () => void events.fetchNextPage(),
    },
  }
}

/** The link to the events ledger, keeping the current window. */
function usageWindowHref(path: string, window: OrganizationUsageWindowKey): string {
  return serializeOrganizationUsageParams(path, {
    preset: window.preset,
    startDate: window.startDate ?? null,
    endDate: window.endDate ?? null,
  })
}

/** Downloads the window's CSV: the credit ledger, or one row per member for adoption. */
export function exportUsageCsv(
  organizationId: string,
  window: OrganizationUsageWindowKey,
  report: 'usage' | 'adoption'
): Promise<void> {
  const params = new URLSearchParams({ preset: window.preset, timezone: window.timezone })
  if (window.startDate) params.set('startDate', window.startDate)
  if (window.endDate) params.set('endDate', window.endDate)
  const path = report === 'adoption' ? 'adoption/export' : 'export'
  return downloadCsvExport({
    url: `/api/organizations/${organizationId}/usage/${path}?${params}`,
    filename: `organization-${report}-${new Date().toISOString().slice(0, 10)}.csv`,
    failure: `Failed to export ${report}`,
  })
}
