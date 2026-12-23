import { EmptyState, type EmptyStateProps } from '@/components/empty-state/empty-state'

/**
 * The extension's one dead-end or gate view: the app's view-level notice on the panel's content
 * edge, never a centred box.
 */
export function ExtensionNotice(props: EmptyStateProps) {
  return (
    <main className='h-dvh bg-[var(--bg)] pt-2 text-[var(--text-primary)]'>
      <EmptyState {...props} />
    </main>
  )
}
