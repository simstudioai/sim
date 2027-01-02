'use client'

import { type ButtonHTMLAttributes, forwardRef, type ReactNode } from 'react'
import { cn } from '../../lib/cn'
import { chipVariants } from '../chip/chip'
import { forcedColorsSelectedClass } from '../chip/chrome'

export interface CalendarDayCellProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'children'
> {
  /**
   * Strong `primary` fill — the selected calendar day or an active weekday toggle. Exposed as
   * `aria-pressed`, and as the system `Highlight` fill in forced colours so it never reads as today.
   */
  selected?: boolean
  /** The `border` shadow-ring marking today, exposed as `aria-current='date'`. Ignored while `selected`. */
  today?: boolean
  /**
   * Fills the container width (the weekday-toggle row) instead of the fixed
   * 30px square used by the calendar's month grid.
   */
  fullWidth?: boolean
  children: ReactNode
}

/**
 * The single day pill shared by the {@link Calendar} month grid and any
 * chip-aligned day toggle (e.g. the scheduled-task weekly "Repeat on" row).
 * Built from `chipVariants` so the chrome — height, radius, centered glyph,
 * `primary` selected fill, `border` today ring — lives in one place and the
 * row of weekday toggles reads as a sibling of the date picker rather than a
 * separate control.
 *
 * @example
 * <CalendarDayCell selected={isSelected} today={isToday} onClick={pick}>{day}</CalendarDayCell>
 *
 * @example
 * // Weekday toggle: fill the column; `selected` drives `aria-pressed`.
 * <CalendarDayCell selected={on} fullWidth aria-label='Monday' onClick={toggle}>M</CalendarDayCell>
 */
export const CalendarDayCell = forwardRef<HTMLButtonElement, CalendarDayCellProps>(
  function CalendarDayCell(
    { selected = false, today = false, fullWidth = false, className, children, type, ...props },
    ref
  ) {
    return (
      <button
        ref={ref}
        type={type ?? 'button'}
        aria-pressed={selected}
        aria-current={today ? 'date' : undefined}
        className={cn(
          chipVariants({
            variant: selected ? 'primary' : today ? 'border-shadow' : undefined,
          }),
          'justify-center p-0 max-md:pointer-coarse:min-h-0 max-md:pointer-coarse:min-w-0',
          fullWidth ? 'h-7.5 w-full' : 'size-7.5',
          selected ? forcedColorsSelectedClass : 'text-[var(--text-body)]',
          className
        )}
        {...props}
      >
        {children}
      </button>
    )
  }
)
