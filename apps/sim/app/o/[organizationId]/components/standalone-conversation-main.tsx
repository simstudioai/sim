import type { ReactNode, RefObject } from 'react'

interface StandaloneConversationMainProps {
  /** Where files dropped anywhere on the page land in the composer. */
  dropTargetRef: RefObject<HTMLElement | null>
  children: ReactNode
}

/**
 * The standalone quick chat's page (`OrganizationConversation` with `panelOptions`, opened from the
 * extension). It renders outside `WorkspaceChrome`, so it owns the page's `main` landmark.
 */
export function StandaloneConversationMain({
  dropTargetRef,
  children,
}: StandaloneConversationMainProps) {
  return (
    <main
      ref={dropTargetRef}
      className='ph-no-capture flex h-dvh min-w-0 flex-col overflow-hidden bg-[var(--bg)] text-[var(--text-primary)]'
    >
      {children}
    </main>
  )
}
