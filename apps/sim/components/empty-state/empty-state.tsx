import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'

export interface EmptyStateProps {
  title: string
  description?: string
  action?: ReactNode
  /**
   * The gutter it sits on: `resource` (default) inside a resource view, `page` under a page title,
   * `panel` in a side panel, `none` when its container already pads.
   */
  inset?: 'resource' | 'page' | 'panel' | 'none'
}

const INSET_CLASSES = {
  resource: 'px-3 md:px-6',
  page: 'px-4 md:px-page-inline',
  panel: 'px-4',
  none: '',
} as const

/**
 * A view-level notice (a gate, a missing item, a failed or empty view): a title line in text ink,
 * an optional muted line under it, and optional chips, on the content edge where the view's first
 * line would be. No illustration and no centred box. A list that is merely empty uses its own
 * muted `empty` line instead.
 */
export function EmptyState({ title, description, action, inset = 'resource' }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-start py-2.5 text-left text-sm', INSET_CLASSES[inset])}>
      <p className='text-[var(--text-primary)]'>{title}</p>
      {description ? <p className='mt-0.5 text-[var(--text-muted)]'>{description}</p> : null}
      {action ? <div className='mt-3 flex items-center gap-2'>{action}</div> : null}
    </div>
  )
}
