'use client'

import * as React from 'react'
import { Search } from '../../icons'
import { cn } from '../../lib/cn'
import { isImeKeyEvent } from '../../lib/keyboard'
import { ChipInput, type ChipInputProps } from '../chip-input/chip-input'

const SEARCH_FIELD_WIDTH_CLASS = {
  menu: 'w-full md:w-60 md:max-w-full',
  fill: 'w-full',
} as const

interface SearchFieldProps extends Omit<
  ChipInputProps,
  'icon' | 'value' | 'onChange' | 'placeholder' | 'type' | 'endAdornment' | 'displayValue'
> {
  value: string
  onChange: (value: string) => void
  /** `Search {noun}…`; also the field's accessible name, without the ellipsis. */
  placeholder: string
  /**
   * `menu` is the toolbar width (15rem, the menu width), the whole row on a phone; `fill` takes
   * the row or panel, as in a dialog or side panel.
   * @default 'fill'
   */
  width?: keyof typeof SEARCH_FIELD_WIDTH_CLASS
}

/**
 * The one search box: a {@link ChipInput} with the `Search` glyph. Escape
 * clears a typed query, then blurs the empty field. Find-in-view is `FindBar`,
 * not this.
 *
 * @example
 * ```tsx
 * <SearchField value={query} onChange={setQuery} placeholder='Search members…' />
 * ```
 */
export const SearchField = React.forwardRef<HTMLInputElement, SearchFieldProps>(
  ({ value, onChange, placeholder, width = 'fill', className, onKeyDown, ...props }, ref) => (
    <ChipInput
      ref={ref}
      icon={Search}
      type='text'
      autoComplete='off'
      spellCheck={false}
      aria-label={placeholder.replace(/…$/, '')}
      data-clear-on-escape=''
      {...props}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      className={cn(SEARCH_FIELD_WIDTH_CLASS[width], className)}
      onKeyDown={(event) => {
        // A dialog around the field already prevents a clearing Escape (so it stays open); only the
        // caller's own handler opts out.
        const preventedBefore = event.defaultPrevented
        onKeyDown?.(event)
        const callerPrevented = !preventedBefore && event.defaultPrevented
        if (callerPrevented || event.key !== 'Escape' || isImeKeyEvent(event)) {
          return
        }
        if (!value) {
          event.currentTarget.blur()
          return
        }
        onChange('')
      }}
    />
  )
)

SearchField.displayName = 'SearchField'

/** Whether a key event's target is a `SearchField`, which clears itself on Escape. */
export function isSearchFieldTarget(target: EventTarget | null): target is HTMLInputElement {
  return target instanceof HTMLInputElement && target.dataset.clearOnEscape !== undefined
}

/**
 * Whether this Escape only clears a filled `SearchField`: a surface around it (dialog, menu,
 * popover) stays open for it and closes on the next Escape.
 */
export function isClearingSearchField(target: EventTarget | null): boolean {
  return isSearchFieldTarget(target) && target.value !== ''
}
