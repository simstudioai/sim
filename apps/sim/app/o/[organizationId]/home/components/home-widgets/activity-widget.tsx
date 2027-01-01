'use client'

import { useState } from 'react'
import { ChartFrame, ChipDropdown, LineChart } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import { addCalendarDays, getBrowserTimezone, zonedWallClock } from '@sim/utils/timezone'
import { QueryLoadError } from '@/components/resource-states'
import { isBlockingQueryError, isRefusedReadError, readableData } from '@/lib/api/client/errors'
import { Widget } from '@/app/o/[organizationId]/home/components/home-widgets/widget'
import { useOrganizationActivitySummary } from '@/hooks/queries/organization-activity'

const RANGE_DAYS = [7, 30, 90] as const
type RangeDays = (typeof RANGE_DAYS)[number]
const RANGE_OPTIONS = RANGE_DAYS.map((days) => ({
  value: String(days),
  label: `Past ${days} days`,
}))
/** One read of daily buckets covers every range the menu offers. */
const READ_DAYS = RANGE_DAYS[RANGE_DAYS.length - 1]
const CHART_HEIGHT = 166

/**
 * The daily run buckets behind Tasks run. Home's widget choices read the same query, so a viewer
 * whom usage tracking refuses (403/404), though they looked eligible, is never offered the widget.
 */
export function useTasksRunSummary(organizationId: string, enabled = true) {
  const [timezone] = useState(getBrowserTimezone)
  const endDate = zonedWallClock(new Date(), timezone).slice(0, 10)
  const summary = useOrganizationActivitySummary(
    organizationId,
    { preset: 'custom', startDate: addCalendarDays(endDate, -(READ_DAYS - 1)), endDate, timezone },
    { enabled }
  )
  return { summary, refused: isRefusedReadError(summary.error, { includeSignedOut: false }) }
}

interface ActivityWidgetProps {
  organizationId: string
  onHide: () => void
}

/** Tasks run: the organization's workflow and chat runs per day, read from usage tracking. */
export function ActivityWidget({ organizationId, onHide }: ActivityWidgetProps) {
  const [range, setRange] = useState<RangeDays>(RANGE_DAYS[0])
  const { summary } = useTasksRunSummary(organizationId)
  const data = readableData(summary)
  const points = (data?.series ?? []).slice(-range).map((point) => ({
    timestamp: point.timestamp,
    value: point.workflowRuns + point.chatRuns,
  }))
  const total = points.reduce((sum, point) => sum + point.value, 0)
  return (
    <Widget
      name='Tasks run'
      onHide={onHide}
      // A blank figure holds its line while the read is pending, so the chart never moves down.
      figure={data ? formatCount(total) : summary.isPending ? '\u00a0' : undefined}
      action={
        <ChipDropdown
          variant='ghost'
          align='end'
          matchTriggerWidth={false}
          aria-label='Time range'
          options={RANGE_OPTIONS}
          value={String(range)}
          onChange={(value) => {
            const days = RANGE_DAYS.find((option) => String(option) === value)
            if (days) setRange(days)
          }}
        />
      }
    >
      {summary.isError && <QueryLoadError query={summary} fallback="Couldn't load runs" />}
      {!isBlockingQueryError(summary) && (
        <ChartFrame height={CHART_HEIGHT} loading={summary.isPending}>
          <LineChart
            label=''
            accessibleName='Tasks run per day'
            unit='runs'
            data={points}
            color='var(--plot-1)'
            height={CHART_HEIGHT}
          />
        </ChartFrame>
      )}
    </Widget>
  )
}
