import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { HomeHeaderRow } from '@/components/home/organization-landing'
import { LoadingStatus } from '@/components/ui'
import { RESOURCE_HEADER_CLASSES } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'

interface HomeFallbackProps {
  header?: ReactNode
}

/**
 * Suspense fallback for the home/Chat surface. `Home` reads the `?resource=`
 * URL param via nuqs (`useQueryState`, which uses `useSearchParams`
 * internally), so it must sit under a Suspense boundary. This renders the
 * surface background so a suspend never flashes a blank frame before the chat
 * mounts.
 */
export function HomeFallback({ header }: HomeFallbackProps) {
  return (
    <div className={cn('h-full bg-[var(--bg)]', header && RESOURCE_HEADER_CLASSES.layout)}>
      {header && <HomeHeaderRow>{header}</HomeHeaderRow>}
    </div>
  )
}

/**
 * Every chat route's placeholder until its conversation mounts: the chat header's row, empty, then
 * "Loading chat…" where the transcript will be, so the loaded chat lands without a jump.
 */
export function ChatFallback() {
  return (
    <div
      className={cn('flex h-full min-h-0 flex-col bg-[var(--bg)]', RESOURCE_HEADER_CLASSES.layout)}
    >
      <div className={RESOURCE_HEADER_CLASSES.content} />
      <LoadingStatus>Loading chat…</LoadingStatus>
    </div>
  )
}
