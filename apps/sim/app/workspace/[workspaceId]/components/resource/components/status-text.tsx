import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'

/**
 * A row's state by what it asks of the reader: `settled` (done either way, or waiting) keeps the
 * row's muted ink, `active` (still moving) takes the accent, and `failed` the error ink, so the
 * exceptions stand out.
 */
export type StatusTone = 'settled' | 'active' | 'failed'

const TONE_CLASS: Record<StatusTone, string> = {
  settled: 'text-[var(--text-muted)]',
  active: 'text-[var(--brand-blue)]',
  failed: 'text-[var(--text-error)]',
}

/** The ink a {@link StatusTone} paints, for a filter option's dot. */
export const STATUS_TONE_COLOR: Record<StatusTone, string> = {
  settled: 'var(--text-muted)',
  active: 'var(--brand-blue)',
  failed: 'var(--text-error)',
}

interface StatusTextProps {
  tone: StatusTone
  children: ReactNode
  /** Type size; the label inherits the cell's otherwise. */
  className?: string
}

/**
 * The one status label for a list cell or a details line (a run, a test, a document, a table
 * cell), never a badge. Each list maps its states to a {@link StatusTone}.
 */
export function StatusText({ tone, children, className }: StatusTextProps) {
  return (
    <span className={cn('truncate whitespace-nowrap', TONE_CLASS[tone], className)}>
      {children}
    </span>
  )
}
