'use client'

import { useState } from 'react'
import { ChipDatePicker, ChipDropdown, type ChipDropdownOption } from '@sim/emcn'

interface DateRangeFilterProps {
  /** The preset periods, including the one that means a custom range. */
  options: ChipDropdownOption[]
  /** The option value that means a custom range, such as `custom` or `Custom range`. */
  customValue: string
  value: string
  startDate?: string
  endDate?: string
  /** A preset other than the custom range was chosen. */
  onPresetChange: (value: string) => void
  /** A custom range was applied; the caller stores it together with `customValue`. */
  onRangeChange: (start: string, end: string) => void
  /** Adds time-of-day to the range bounds. */
  showTime?: boolean
  /** Today (`YYYY-MM-DD`) in the filter's timezone when it can differ from the browser's. */
  today?: string
  align?: 'start' | 'end'
  /**
   * `ghost` on a toolbar line (after a search field, beside a page's tabs), like every filter
   * there; the default is a field, for a settings row.
   */
  variant?: 'ghost'
}

/**
 * The one date filter for every log: a preset period, and for a custom range a
 * `ChipDatePicker` holding its dates. Choosing "Custom range" opens the calendar; the range is
 * handed back only on Apply, so cancelling leaves the previous period in place.
 */
export function DateRangeFilter({
  options,
  customValue,
  value,
  startDate,
  endDate,
  onPresetChange,
  onRangeChange,
  showTime = false,
  today,
  align = 'start',
  variant,
}: DateRangeFilterProps) {
  const [picking, setPicking] = useState(false)
  const isCustom = value === customValue && Boolean(startDate) && Boolean(endDate)

  return (
    <div className='flex shrink-0 items-center gap-2'>
      <ChipDropdown
        aria-label='Time range'
        variant={variant}
        options={options}
        value={picking ? customValue : value}
        onChange={(next) => {
          if (next === customValue) setPicking(true)
          else onPresetChange(next)
        }}
        align={align}
        matchTriggerWidth={false}
      />
      {(isCustom || picking) && (
        <ChipDatePicker
          mode='range'
          startDate={isCustom ? startDate : undefined}
          endDate={isCustom ? endDate : undefined}
          showTime={showTime}
          today={today}
          variant={variant}
          align={align}
          open={picking}
          onOpenChange={setPicking}
          onRangeChange={(start, end) => {
            setPicking(false)
            onRangeChange(start, end)
          }}
        />
      )}
    </div>
  )
}
