'use client'

import { useState } from 'react'
import {
  ChartFrame,
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger,
  LineChart,
} from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'
import { getBrowserTimezone } from '@sim/utils/timezone'
import { ApiClientError } from '@/lib/api/client/errors'
import { Widget } from '@/app/o/[organizationId]/home/components/home-widgets/widget'
import { useOrganizationActivitySummary } from '@/hooks/queries/organization-activity'

const DAY_MS = 24 * 60 * 60 * 1000
const RANGE_DAYS = [7, 30, 90] as const
type RangeDays = (typeof RANGE_DAYS)[number]
/** One read of daily buckets covers every range the menu offers. */
const READ_DAYS = RANGE_DAYS[RANGE_DAYS.length - 1]
const CHART_HEIGHT = 166

/** The calendar date `days` before `date`, both `YYYY-MM-DD`; noon UTC keeps the arithmetic off DST edges. */
function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)
}

function calendarDate(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant)
}

interface ActivityWidgetProps {
  organizationId: string
}

/** Tasks run: the organization's workflow and chat runs per day, read from usage tracking. */
export function ActivityWidget({ organizationId }: ActivityWidgetProps) {
  const [range, setRange] = useState<RangeDays>(RANGE_DAYS[0])
  const [timezone] = useState(getBrowserTimezone)
  const endDate = calendarDate(Date.now(), timezone)
  const summary = useOrganizationActivitySummary(organizationId, {
    preset: 'custom',
    startDate: daysBefore(endDate, READ_DAYS - 1),
    endDate,
    timezone,
  })
  // Usage tracking refused the read though the viewer looked eligible: show nothing rather than a failure.
  if (summary.error instanceof ApiClientError && [403, 404].includes(summary.error.status))
    return null
  const points = (summary.data?.series ?? []).slice(-range).map((point) => ({
    timestamp: point.timestamp,
    value: point.workflowRuns + point.chatRuns,
  }))
  const total = points.reduce((sum, point) => sum + point.value, 0)
  return (
    <Widget
      label='Tasks run'
      figure={total.toLocaleString()}
      action={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Chip rightIcon={ChevronDown}>Last {range} days</Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end'>
            <DropdownMenuRadioGroup aria-label='Range'>
              {RANGE_DAYS.map((days) => (
                <DropdownMenuItem
                  key={days}
                  role='menuitemradio'
                  aria-checked={range === days}
                  onSelect={() => setRange(days)}
                >
                  Last {days} days
                </DropdownMenuItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      <ChartFrame
        height={CHART_HEIGHT}
        loading={summary.isPending}
        error={summary.isError ? 'This chart could not load.' : undefined}
        onRetry={() => void summary.refetch()}
      >
        <LineChart label='' data={points} color='var(--text-muted)' height={CHART_HEIGHT} />
      </ChartFrame>
    </Widget>
  )
}
