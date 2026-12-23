'use client'

import { useState } from 'react'
import { ChartFrame, ChipDropdown, LineChart } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { getBrowserTimezone, zonedWallClock } from '@sim/utils/timezone'
import { ResourceLoadError } from '@/components/resource-states'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { Widget } from '@/app/o/[organizationId]/home/components/home-widgets/widget'
import { useOrganizationActivitySummary } from '@/hooks/queries/organization-activity'
import { isHomeReadRefused } from '@/hooks/queries/organization-home'

const DAY_MS = 24 * 60 * 60 * 1000
const RANGE_DAYS = [7, 30, 90] as const
type RangeDays = (typeof RANGE_DAYS)[number]
const RANGE_OPTIONS = RANGE_DAYS.map((days) => ({
  value: String(days),
  label: `Last ${days} days`,
}))
/** One read of daily buckets covers every range the menu offers. */
const READ_DAYS = RANGE_DAYS[RANGE_DAYS.length - 1]
const CHART_HEIGHT = 166

/** The calendar date `days` before `date`, both `YYYY-MM-DD`; noon UTC keeps the arithmetic off DST edges. */
function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)
}

/**
 * The daily run buckets behind Tasks run. Home's widget choices read the same query, so a viewer
 * whom usage tracking refuses (403/404), though they looked eligible, is never offered the widget.
 */
export function useTasksRunSummary(organizationId: string, enabled = true) {
  const [timezone] = useState(getBrowserTimezone)
  const endDate = zonedWallClock(new Date(), timezone).slice(0, 10)
  const summary = useOrganizationActivitySummary(
    organizationId,
    { preset: 'custom', startDate: daysBefore(endDate, READ_DAYS - 1), endDate, timezone },
    { enabled }
  )
  return { summary, refused: isHomeReadRefused(summary.error) }
}

interface ActivityWidgetProps {
  organizationId: string
}

/** Tasks run: the organization's workflow and chat runs per day, read from usage tracking. */
export function ActivityWidget({ organizationId }: ActivityWidgetProps) {
  const [range, setRange] = useState<RangeDays>(RANGE_DAYS[0])
  const { summary } = useTasksRunSummary(organizationId)
  const data = isBlockingQueryError(summary) ? undefined : summary.data
  const points = (data?.series ?? []).slice(-range).map((point) => ({
    timestamp: point.timestamp,
    value: point.workflowRuns + point.chatRuns,
  }))
  const total = points.reduce((sum, point) => sum + point.value, 0)
  return (
    <Widget
      label='Tasks run'
      figure={data ? formatCount(total) : undefined}
      action={
        <ChipDropdown
          variant='ghost'
          align='end'
          matchTriggerWidth={false}
          aria-label='Range'
          options={RANGE_OPTIONS}
          value={String(range)}
          onChange={(value) => {
            const days = RANGE_DAYS.find((option) => String(option) === value)
            if (days) setRange(days)
          }}
        />
      }
    >
      {summary.isError && (
        <ResourceLoadError
          message="Couldn't load runs"
          onRetry={() => void summary.refetch()}
          isRetrying={summary.isFetching}
        />
      )}
      {!isBlockingQueryError(summary) && (
        <ChartFrame height={CHART_HEIGHT} loading={summary.isPending}>
          <LineChart
            label=''
            accessibleName='Tasks run per day'
            unit='runs'
            data={points}
            color='var(--text-muted)'
            height={CHART_HEIGHT}
          />
        </ChartFrame>
      )}
    </Widget>
  )
}
