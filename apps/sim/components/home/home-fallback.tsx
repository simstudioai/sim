import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'
import { HomeHeaderRow } from '@/components/home/organization-landing'
import { LoadingStatus } from '@/components/ui'
import { RESOURCE_HEADER_CLASSES } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'

interface HomeFallbackProps {
  header?: ReactNode
}

/**
 * The home/Chat surface's empty frame (its background and, with a header, its top bar) while the
 * chat cannot mount yet: a Suspense fallback, or before a mode resolves.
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
