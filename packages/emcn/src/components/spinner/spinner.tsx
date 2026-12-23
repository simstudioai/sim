import { cn } from '../../lib/cn'

interface SpinnerProps {
  /** Layout only (margins, visibility), or `text-current` on an inverse surface. The size is fixed. */
  className?: string
}

/**
 * The one loading indicator: a 14px ring in two tones, a quiet track with the moving arc in the
 * current ink (text ink by default). Hidden from assistive technology, since the label or status
 * beside it carries the meaning.
 */
export function Spinner({ className }: SpinnerProps) {
  return (
    <span
      aria-hidden='true'
      className={cn(
        'block size-3.5 shrink-0 animate-spin rounded-full border-2 border-[var(--border)] border-t-current text-[var(--text-primary)] [animation-duration:800ms] motion-reduce:animate-none forced-colors:border-[GrayText] forced-colors:border-t-[CanvasText]',
        className
      )}
    />
  )
}
