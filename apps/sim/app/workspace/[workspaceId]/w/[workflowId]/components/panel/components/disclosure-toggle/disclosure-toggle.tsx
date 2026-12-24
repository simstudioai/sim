import { cn, disclosureChevronClass, focusRingOutsetClass } from '@sim/emcn'
import { ChevronDown } from '@sim/emcn/icons'

interface DisclosureToggleProps {
  label: string
  expanded: boolean
  onToggle: () => void
  disabled?: boolean
  /** Layout only. */
  className?: string
}

/**
 * The panel's one show/hide heading: a muted label with the disclosure chevron, turned
 * down while open. The editor's "Additional fields" and the toolbar's block sections.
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
      <ChevronDown className={cn(disclosureChevronClass, !expanded && '-rotate-90')} />
    </button>
  )
}
