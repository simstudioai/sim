import { ChevronDown } from '../../icons'
import { chipIconSlotClass } from './chrome'

/**
 * Canonical trailing chevron adornment for chip-style dropdown triggers — a
 * 16px hidden-from-AT slot holding the 16px {@link ChevronDown} glyph in
 * `--text-icon`, as `ChipDropdown` and `ChipDatePicker` render it. Use it
 * inside hand-built `chipVariants` triggers (breadcrumb dropdowns, header
 * "New column"-style buttons) instead of re-deriving the span + icon markup.
 *
 * @example
 * <button type='button' className={chipVariants()}>
 *   <span className={chipContentLabelClass}>New column</span>
 *   <ChipChevronDown />
 * </button>
 */
export function ChipChevronDown() {
  return (
    <span aria-hidden className={`${chipIconSlotClass} text-[var(--text-icon)]`}>
      <ChevronDown className='size-4' />
    </span>
  )
}
