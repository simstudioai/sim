'use client'

import dynamic from 'next/dynamic'
import { LoadingStatus } from '@/components/ui'

const loadMothershipChat = () =>
  import('@/app/workspace/[workspaceId]/home/components/mothership-chat/mothership-chat')

/**
 * The conversation view, loaded on demand. It renders every message's markdown, code and
 * diagrams, none of which an empty composer shows, so a Home landing stays light; an existing chat
 * shows the loading line until it arrives.
 */
export const MothershipChat = dynamic(() => loadMothershipChat().then((m) => m.MothershipChat), {
  loading: () => (
    <div className='mt-[var(--workspace-content-title-bar-inset)] flex min-h-0 flex-1'>
      <LoadingStatus>Loading chat…</LoadingStatus>
    </div>
  ),
})

/** Starts the conversation view's download; a landing calls it on composer focus or hover. */
export function prefetchMothershipChat() {
  loadMothershipChat().catch(() => {})
}
