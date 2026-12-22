import type { ReactNode } from 'react'

export interface EmptyStateProps {
  title: string
  description?: string
  action?: ReactNode
}

/**
 * A view-level notice (a gate, a missing item, a failed or empty view): a title line in text ink,
 * an optional muted line under it, and optional chips, on the content edge where the view's first
 * line would be. No illustration and no centred box. A list that is merely empty uses its own
 * muted `empty` line instead.
 */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className='flex flex-col items-start px-3 py-2.5 text-left text-sm md:px-6'>
      <p className='text-[var(--text-primary)]'>{title}</p>
      {description ? <p className='mt-0.5 text-[var(--text-muted)]'>{description}</p> : null}
      {action ? <div className='mt-3 flex items-center gap-2'>{action}</div> : null}
    </div>
  )
}
