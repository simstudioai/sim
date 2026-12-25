import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'

interface EmptyLineProps {
  children: ReactNode
  /**
   * Where the line's text starts: `row` indents it by a row's 8px padding, so it sits where a
   * row's text would; `page` puts it on a resource page's column edge, under the header, on a
   * row's 40px line.
   */
  inset?: 'none' | 'row' | 'page'
  /** Layout only: a page's gutter or a frame's height. */
  className?: string
}

/**
 * The one empty line: a single muted line where the first row would be, in an empty list; never
 * a card, an illustration or a second line. A search that matched nothing is the app's
 * `ResourceNoResults`, and a view-level gate its `EmptyState`. A line whose content renders
 * nothing (a load failure raised as a notification) takes no space.
 */
export function EmptyLine({ children, inset = 'none', className }: EmptyLineProps) {
  return (
    <div
      className={cn(
        'm-0 flex min-h-7.5 items-center gap-2 text-sm text-[var(--text-muted)] empty:hidden',
        inset === 'row' && 'pl-2',
        inset === 'page' && 'min-h-10 px-4 md:px-page-inline',
        className
      )}
    >
      {children}
    </div>
  )
}
