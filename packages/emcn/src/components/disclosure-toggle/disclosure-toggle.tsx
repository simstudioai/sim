import { cn } from '../../lib/cn'
import { DisclosureChevron } from '../chip/chevron'
import { focusRingOutsetClass } from '../chip/chrome'

interface DisclosureToggleProps {
  label: string
  expanded: boolean
  onToggle: () => void
  disabled?: boolean
  /** Layout only. */
  className?: string
}

/**
 * A show/hide heading: a muted label with the trailing {@link DisclosureChevron}, turning down
 * while open. For a block of optional fields or a group under a label; a row that opens its own
 * details puts the chevron at its end instead.
 *
 * @example
 * <DisclosureToggle label='Additional fields' expanded={open} onToggle={() => setOpen(!open)} />
 */
export function DisclosureToggle({
  label,
  expanded,
  onToggle,
  disabled,
  className,
}: DisclosureToggleProps) {
  return (
    <button
      type='button'
      aria-expanded={expanded}
      onClick={onToggle}
      disabled={disabled}
      className={cn(
        'flex items-center gap-1 rounded-sm text-left text-control text-[var(--text-muted)] disabled:pointer-events-none hover-hover:text-[var(--text-primary)]',
        focusRingOutsetClass,
        className
      )}
    >
      {label}
      <DisclosureChevron expanded={expanded} />
    </button>
  )
}
