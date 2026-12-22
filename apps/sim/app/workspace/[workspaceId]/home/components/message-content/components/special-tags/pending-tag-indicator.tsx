import { Spinner } from '@sim/emcn'

interface PendingTagIndicatorProps {
  /** Activity phrase next to the spinner. */
  label: string
}

/**
 * Renders the turn-level activity indicator: the platform spinner beside a muted label.
 */
export function PendingTagIndicator({ label }: PendingTagIndicatorProps) {
  return (
    <div className='flex animate-stream-fade-in items-center gap-2'>
      <span className='flex size-4 shrink-0 items-center justify-center'>
        <Spinner />
      </span>
      <span className='text-sm text-[var(--text-muted)]'>{label}</span>
    </div>
  )
}
