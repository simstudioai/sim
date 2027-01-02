'use client'

import { Chip, ChipDropdown } from '@sim/emcn'
import { Clock, RefreshCw } from '@sim/emcn/icons'
import { getTimezoneAbbreviation } from '@sim/utils/formatting'
import { getBrowserTimezone, zonedWallClock } from '@sim/utils/timezone'
import { DASHBOARD_RANGES, type DashboardRange } from '@/lib/dashboards/spec'
import { DASHBOARD_RANGE_LABELS, type DashboardTimeRange } from '@/lib/dashboards/time'
import { DateRangeFilter } from '@/app/workspace/[workspaceId]/components/date-range-filter'

interface DashboardControlsProps {
  period: DashboardRange | 'custom'
  range: DashboardTimeRange
  timeZone: string
  zone: 'utc' | 'local'
  isFetching: boolean
  rangeError: boolean
  onPeriodChange: (period: DashboardRange | 'custom') => void
  onCalendarChange: (from: string, to: string) => void
  onZoneChange: (zone: 'utc' | 'local') => void
  onRefresh: () => void
}

const RANGE_OPTIONS = [
  ...DASHBOARD_RANGES.map((value) => ({ value, label: DASHBOARD_RANGE_LABELS[value] })),
  { value: 'custom', label: 'Custom range' },
]

const isDashboardRange = (value: string): value is DashboardRange =>
  (DASHBOARD_RANGES as readonly string[]).includes(value)

export function DashboardControls({
  period,
  range,
  timeZone,
  zone,
  isFetching,
  rangeError,
  onPeriodChange,
  onCalendarChange,
  onZoneChange,
  onRefresh,
}: DashboardControlsProps) {
  const localTimeZone = getBrowserTimezone()
  const zoneLabel = getTimezoneAbbreviation(localTimeZone, new Date(range.to))
  const hasCustomRange = period === 'custom' && !rangeError
  return (
    <div className='flex max-w-full shrink-0 flex-wrap items-center gap-2'>
      <DateRangeFilter
        variant='ghost'
        showTime
        today={zonedWallClock(new Date(), timeZone).slice(0, 10)}
        align='end'
        options={RANGE_OPTIONS}
        customValue='custom'
        value={period}
        startDate={hasCustomRange ? zonedWallClock(new Date(range.from), timeZone) : undefined}
        endDate={
          hasCustomRange ? zonedWallClock(new Date(Date.parse(range.to) - 1), timeZone) : undefined
        }
        onPresetChange={(value) => {
          if (isDashboardRange(value)) onPeriodChange(value)
        }}
        onRangeChange={onCalendarChange}
      />
      <ChipDropdown
        aria-label='Dashboard timezone'
        variant='ghost'
        leftIcon={Clock}
        className='shrink-0'
        value={zone}
        matchTriggerWidth={false}
        options={[
          { value: 'local', label: zoneLabel },
          { value: 'utc', label: 'UTC' },
        ]}
        onChange={(value) => {
          if (value !== 'utc' && value !== 'local') throw new Error('Invalid dashboard timezone')
          onZoneChange(value)
        }}
      />
      <Chip
        leftIcon={RefreshCw}
        disabled={isFetching}
        disabledReason='Refreshing dashboard'
        aria-label={isFetching ? 'Refreshing dashboard' : 'Refresh dashboard'}
        onClick={onRefresh}
      />
    </div>
  )
}
