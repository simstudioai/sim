'use client'

import type { ComponentType } from 'react'
import { cn } from '../../lib/cn'
import { Chip } from '../chip/chip'

/** One view in a {@link ChipTabs} row. */
interface ChipTabsOption<T extends string = string> {
  value: T
  label: string
  icon?: ComponentType<{ className?: string }>
}

interface ChipTabsProps<T extends string = string> {
  /** Views in display order. */
  options: readonly ChipTabsOption<T>[]
  /** The view on screen. */
  value: T
  /** Called with the picked view; the current one is a no-op, so no duplicate history entry. */
  onChange: (value: T) => void
  /** Names the row for assistive tech, e.g. `Home modes`. */
  'aria-label': string
  className?: string
}

/**
 * The one in-page view switcher: a row of bare chips, the current view held in
 * its `active` fill. Home's modes and every page-level view switch (People,
 * Meetings, settings views) use it. The row is a `nav` and the current chip
 * carries `aria-current='page'`, because each view is a URL state.
 *
 * A binary on/off setting is a `Switch` in a `SettingsRow`, not tabs; a tabbed
 * dialog uses `ChipModalTabs`.
 *
 * @example
 * <ChipTabs aria-label='People view' value={view} onChange={setView} options={VIEWS} />
 */
export function ChipTabs<T extends string>({
  options,
  value,
  onChange,
  'aria-label': ariaLabel,
  className,
}: ChipTabsProps<T>) {
  return (
    <nav aria-label={ariaLabel} className={cn('flex min-w-0 items-center gap-0.5', className)}>
      {options.map((option) => {
        const current = option.value === value
        return (
          <Chip
            key={option.value}
            active={current}
            aria-current={current ? 'page' : undefined}
            leftIcon={option.icon}
            mobileCompact
            onClick={() => {
              if (!current) onChange(option.value)
            }}
          >
            {option.label}
          </Chip>
        )
      })}
    </nav>
  )
}
