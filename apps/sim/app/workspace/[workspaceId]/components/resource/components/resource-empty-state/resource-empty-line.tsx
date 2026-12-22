import type { ReactNode } from 'react'

interface ResourceEmptyLineProps {
  children: ReactNode
}

/**
 * The one empty line on a resource page: muted text where the first row would be, on the first
 * column's text edge. `Resource.Table` renders its `emptyState` in it; a resource page without a
 * table puts it directly under the header.
 */
export function ResourceEmptyLine({ children }: ResourceEmptyLineProps) {
  return (
    <div className='px-4 py-2.5 text-sm text-[var(--text-muted)] md:px-page-inline'>{children}</div>
  )
}
