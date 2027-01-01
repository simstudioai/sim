import { ChevronDown } from '../../icons'
import { cn } from '../../lib/cn'
import { chipIconSlotClass, disclosureChevronClass } from './chrome'

/**
 * Canonical trailing chevron adornment for chip-style dropdown triggers — a
 * 16px hidden-from-AT slot holding the 16px {@link ChevronDown} glyph in
 * `--text-icon`, as `ChipDropdown` and `ChipDatePicker` render it. Use it
 * inside hand-built `chipVariants` triggers (breadcrumb dropdowns, header
 * "New column"-style buttons) instead of re-deriving the span + icon markup.
 *
 * @example
 * <button type='button' className={chipVariants({ trailing: true })}>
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

interface DisclosureChevronProps {
  /** Whether the content it shows is open: the chevron points right while closed, down while open. */
  expanded: boolean
  /** Layout, or a reveal (`opacity-0 group-hover/x:opacity-100`) only. */
  className?: string
}

/**
 * The one expand/collapse chevron: 14px in `--text-icon`, pointing right while collapsed and
 * turning down on the 150ms curve the content opens on (still under reduced motion). Hidden from
 * assistive tech; the control that holds it carries `aria-expanded`.
 *
 * It trails the label on a text toggle, a row or a chip (`rightAdornment`), and leads only on a
 * tree row whose children indent under it.
 *
 * @example
 * <button type='button' aria-expanded={open} onClick={toggle}>
 *   Details <DisclosureChevron expanded={open} />
 * </button>
 */
export function DisclosureChevron({ expanded, className }: DisclosureChevronProps) {
  return (
    <ChevronDown
      aria-hidden
      className={cn(disclosureChevronClass, !expanded && '-rotate-90', className)}
    />
  )
}
