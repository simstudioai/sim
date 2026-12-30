import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'

interface EmbedNoticeProps {
  children: ReactNode
  tone?: 'muted' | 'error'
  /** Layout only: the right padding that clears the embed's own toolbar. */
  className?: string
}

/**
 * The line a document embed (a diff, a dashboard) shows in place of its content: still being
 * written, unavailable here, or a parse error, on the tinted embed surface.
 */
export function EmbedNotice({ children, tone = 'muted', className }: EmbedNoticeProps) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'min-h-14 overflow-auto rounded-lg bg-[var(--surface-tint)] p-4 text-caption whitespace-pre-wrap',
        tone === 'error' ? 'text-[var(--text-error)]' : 'text-[var(--text-muted)]',
        className
      )}
    >
      {children}
    </div>
  )
}
