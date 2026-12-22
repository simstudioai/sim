import type { ReactNode } from 'react'

export interface EmptyStateProps {
  title: string
  description?: string
  graphic?: ReactNode
  action?: ReactNode
}

/**
 * Shared platform empty-state frame with a visual, concise guidance, and an optional action:
 * the platform's left-aligned state, a title line in text ink and a muted line under it.
 *
 * The frame owns the action row's layout so every empty state's chips sit identically —
 * callers pass the chips themselves, not a wrapper.
 */
export function EmptyState({ title, description, graphic, action }: EmptyStateProps) {
  return (
    <div className='flex min-h-0 flex-1 flex-col items-start justify-center px-6 py-8 text-left'>
      {graphic ? <div className='mb-6 flex items-center'>{graphic}</div> : null}
      <p className='text-sm text-[var(--text-primary)]'>{title}</p>
      {description ? (
        <p className='mt-0.5 max-w-[240px] text-sm text-[var(--text-muted)]'>{description}</p>
      ) : null}
      {action ? <div className='mt-3 flex items-center gap-2'>{action}</div> : null}
    </div>
  )
}
