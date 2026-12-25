import type { ReactNode } from 'react'
import { EmptyState, type EmptyStateProps } from '@/components/empty-state/empty-state'

interface ExtensionNoticeProps extends EmptyStateProps {
  /** A failed background read of what the notice rests on, shown above it. */
  loadError?: ReactNode
}

/**
 * The extension's one dead-end or gate view: the app's view-level notice on the panel's content
 * edge, never a centred box.
 */
export function ExtensionNotice({ loadError, ...props }: ExtensionNoticeProps) {
  return (
    <main className='h-dvh bg-[var(--bg)] pt-2 text-[var(--text-primary)]'>
      {loadError && <div className='px-3 pb-2'>{loadError}</div>}
      <EmptyState {...props} />
    </main>
  )
}
