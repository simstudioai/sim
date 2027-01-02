'use client'

import { useState } from 'react'
import { ChipDatePicker, ChipDropdown, type ChipDropdownOption, cn } from '@sim/emcn'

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
  /**
   * A ghost filter that leads (`start`) or ends (`end`) its row: the first or last chip puts its
   * mark on the content edge, as `Chip`'s `edge` does. An `end` filter also keeps to its row's
   * end when a flex row wraps it onto a line of its own.
   */
  edge?: 'start' | 'end'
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
  edge,
}: DateRangeFilterProps) {
  const [picking, setPicking] = useState(false)
  const isCustom = value === customValue && Boolean(startDate) && Boolean(endDate)
  const showsRange = isCustom || picking

  return (
    <div className={cn('flex shrink-0 items-center gap-2', edge === 'end' && 'ml-auto')}>
      <ChipDropdown
        aria-label='Time range'
        variant={variant}
        edge={edge === 'end' && showsRange ? undefined : edge}
        options={options}
        value={picking ? customValue : value}
        onChange={(next) => {
          if (next === customValue) setPicking(true)
          else onPresetChange(next)
        }}
        align={align}
        matchTriggerWidth={false}
      />
      {showsRange && (
        <ChipDatePicker
          mode='range'
          startDate={isCustom ? startDate : undefined}
          endDate={isCustom ? endDate : undefined}
          showTime={showTime}
          today={today}
          variant={variant}
          edge={edge === 'end' ? edge : undefined}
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
