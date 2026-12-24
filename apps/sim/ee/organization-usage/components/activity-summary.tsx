'use client'

import { useMemo } from 'react'
import {
  BarChart,
  type BarChartSeries,
  ChartFrame,
  ChartLegend,
  type ChartLegendItem,
  cn,
  DashboardMetric,
  formatChartLatency,
} from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { ResourceLoadError } from '@/components/resource-states'
import { SettingsSection } from '@/components/settings/settings-section'
import { getUserFacingErrorMessage, isBlockingQueryError } from '@/lib/api/client/errors'
import type { OrganizationActivitySummary } from '@/lib/api/contracts/organization-activity'
import {
  USAGE_CHAT_COLOR,
  USAGE_OTHER_COLOR,
  USAGE_PALETTE_CLASS,
} from '@/ee/organization-usage/constants'
import { useLegendHighlight } from '@/ee/organization-usage/hooks/use-legend-highlight'
import { useOrganizationActivitySummary } from '@/hooks/queries/organization-activity'
import type { OrganizationUsageWindowKey } from '@/hooks/queries/utils/organization-usage-keys'

const CHART_HEIGHT = 180

/**
 * Outcome layers, bottom-up. Failed stays red; cancelled, paused and unfinished
 * runs share the neutral remainder.
 */
const OUTCOMES = [
  { id: 'completed', label: 'Completed', color: 'var(--usage-workflow)' },
  { id: 'failed', label: 'Failed', color: 'var(--usage-failed)' },
  { id: 'other', label: 'Other', color: USAGE_OTHER_COLOR },
] as const

const OUTCOME_LEGEND: ChartLegendItem[] = [...OUTCOMES]
const OUTCOME_IDS = OUTCOMES.map((outcome) => outcome.id)

type ActivityPoint = OrganizationActivitySummary['series'][number]

const OUTCOME_VALUE: Record<(typeof OUTCOMES)[number]['id'], (point: ActivityPoint) => number> = {
  completed: (point) => point.completed,
  failed: (point) => point.failed,
  other: (point) => Math.max(0, point.workflowRuns - point.completed - point.failed),
}

interface ActivitySummaryProps {
  summary?: OrganizationActivitySummary
  loading?: boolean
  error: unknown
  isRetrying: boolean
  onRetry: () => void
}

export function formatPercent(rate: number | null): string {
  return rate === null
    ? '—'
    : new Intl.NumberFormat(undefined, {
        style: 'percent',
        maximumFractionDigits: 1,
      }).format(rate)
}

export function ActivitySummary({
  summary: loaded,
  loading,
  error,
  isRetrying,
  onRetry,
}: ActivitySummaryProps) {
  const highlight = useLegendHighlight(OUTCOME_IDS)
  const loadBlocked = isBlockingQueryError({ isError: Boolean(error), error, data: loaded })
  const summary = loadBlocked ? undefined : loaded

  const outcomeSeries = useMemo<BarChartSeries[]>(
    () =>
      OUTCOMES.map((outcome) => ({
        ...outcome,
        data: (summary?.series ?? []).map((point) => ({
          timestamp: point.timestamp,
          value: OUTCOME_VALUE[outcome.id](point),
        })),
      })),
    [summary?.series]
  )

  const chatSeries = useMemo(
    () =>
      summary?.series.map((point) => ({ timestamp: point.timestamp, value: point.chatRuns })) ?? [],
    [summary?.series]
  )

  const totals = summary?.totals
  const metrics = [
    {
      label: 'Workflow runs',
      value: totals && formatCount(totals.workflowRuns),
      description: 'Retained executions, grouped by start date',
    },
    {
      label: 'Chat runs',
      value: totals && formatCount(totals.chatRuns),
    },
    {
      label: 'Chat members',
      value: totals && formatCount(totals.chatMembers),
    },
    {
      label: 'Failure rate',
      value: formatPercent(totals?.failureRate ?? null),
      description: 'Failed workflows as a share of completed and failed workflows',
    },
    {
      label: 'Avg. duration',
      value:
        totals?.averageDurationMs == null
          ? '—'
          : totals.averageDurationMs === 0
            ? '0 ms'
            : formatChartLatency(totals.averageDurationMs),
      description: 'Completed and failed workflows with a recorded duration',
    },
  ]
  const chartState = {
    loading,
    error: loadBlocked ? "Couldn't load activity" : undefined,
    onRetry,
  }

  return (
    <div className={cn('flex flex-col gap-5', USAGE_PALETTE_CLASS)}>
      {Boolean(error) && !loadBlocked && (
        <ResourceLoadError
          message={getUserFacingErrorMessage(error, "Couldn't load activity")}
          isRetrying={isRetrying}
          onRetry={onRetry}
        />
      )}
      <div className='grid grid-cols-[repeat(auto-fit,minmax(min(100px,100%),1fr))] gap-4'>
        {metrics.map((metric) => (
          <DashboardMetric
            key={metric.label}
            {...metric}
            value={metric.value ?? '—'}
            loading={loading}
          />
        ))}
      </div>
      <div className='grid grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))] gap-6'>
        <div className='flex min-w-0 flex-col gap-2'>
          <ChartFrame
            title='Workflow runs'
            description='Other includes canceled, paused, and unfinished runs'
            height={CHART_HEIGHT}
            {...chartState}
          >
            <BarChart
              label=''
              xAxisFormat='date'
              height={CHART_HEIGHT}
              series={outcomeSeries}
              highlightedSeriesId={highlight.highlightedId}
            />
          </ChartFrame>
          <ChartLegend items={OUTCOME_LEGEND} {...highlight.legendProps} />
        </div>
        <ChartFrame title='Chat runs' height={CHART_HEIGHT} {...chartState}>
          <BarChart
            label=''
            xAxisFormat='date'
            height={CHART_HEIGHT}
            data={chatSeries}
            color={USAGE_CHAT_COLOR}
          />
        </ChartFrame>
      </div>
    </div>
  )
}

interface OrganizationActivityOverviewProps {
  organizationId: string
  window: OrganizationUsageWindowKey
  workspaceId?: string
}

export function OrganizationActivityOverview({
  organizationId,
  window,
  workspaceId,
}: OrganizationActivityOverviewProps) {
  const query = useOrganizationActivitySummary(organizationId, window, { workspaceId })
  return (
    <SettingsSection label='Activity'>
      <ActivitySummary
        summary={query.data}
        loading={query.isPending}
        error={query.error}
        isRetrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    </SettingsSection>
  )
}
