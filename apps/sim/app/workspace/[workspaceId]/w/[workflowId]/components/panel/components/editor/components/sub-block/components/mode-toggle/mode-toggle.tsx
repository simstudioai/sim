import { Button, cn } from '@sim/emcn'
import { ArrowLeftRight } from '@sim/emcn/icons'

interface ModeToggleProps {
  /** The alternate mode (manual value, JSON, expression) is showing; the glyph darkens. */
  active: boolean
  /** Names the mode a click switches to, as the tooltip and accessible label. */
  label: string
  onToggle: () => void
  disabled?: boolean
  /** Why the toggle is disabled (a lock, the connection pause), shown on hover. */
  disabledReason?: string
}

/**
 * The ⇄ button in a field's label row that swaps between its two input modes
 * (selector ↔ manual ID, uploader ↔ JSON). The same 24px quiet icon button as
 * the row's copy action, pulled into the row so it never grows the label line.
 */
export function ModeToggle({ active, label, onToggle, disabled, disabledReason }: ModeToggleProps) {
  return (
    <Button
      variant='quiet'
      size='icon-sm'
      aria-label={label}
      onClick={onToggle}
      disabled={disabled}
      disabledReason={disabledReason}
      className='-my-1'
    >
      <ArrowLeftRight className={cn('size-3.5', active && 'text-[var(--text-primary)]')} />
    </Button>
  )
}
