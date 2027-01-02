import type { ComponentType, ReactNode, SVGProps } from 'react'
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

interface StatusDotProps {
  tone: StatusTone
  /** The status the dot stands for, for a dot with no status text beside it. */
  label?: string
  className?: string
}

/** The one status dot, in a {@link StatusTone}'s ink: a filter option's or a row's mark. */
export function StatusDot({ tone, label, className }: StatusDotProps) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        'size-2 shrink-0 rounded-full bg-current forced-colors:bg-[CanvasText]',
        TONE_CLASS[tone],
        className
      )}
    />
  )
}

/** A mark before a status label, drawn in the label's ink. */
export type StatusIcon = ComponentType<SVGProps<SVGSVGElement>>

interface StatusTextProps {
  tone: StatusTone
  children: ReactNode
  /** A mark before the label, in the label's ink, where two states share a tone (Enabled, Disabled). */
  icon?: StatusIcon
  /** Type size; the label inherits the cell's otherwise. */
  className?: string
}

/**
 * The one status label for a list cell or a details line (a run, a test, a document, a table
 * cell), never a badge. Each list maps its states to a {@link StatusTone}.
 */
export function StatusText({ tone, children, icon: Icon, className }: StatusTextProps) {
  if (!Icon) {
    return (
      <span className={cn('truncate whitespace-nowrap', TONE_CLASS[tone], className)}>
        {children}
      </span>
    )
  }
  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1.5 whitespace-nowrap',
        TONE_CLASS[tone],
        className
      )}
    >
      <Icon aria-hidden className='size-3 shrink-0' />
      <span className='truncate'>{children}</span>
    </span>
  )
}
