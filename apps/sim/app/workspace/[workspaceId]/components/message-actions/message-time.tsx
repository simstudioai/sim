'use client'

import { cn } from '@sim/emcn'
import { formatMomentShort } from '@/lib/core/utils/date-display'
import { MESSAGE_HOVER_REVEAL_CLASS } from '@/app/workspace/[workspaceId]/components/message-actions/styles'
import { useHydrated } from '@/hooks/use-hydrated'

interface MessageTimeProps {
  /** Epoch ms. */
  sentAt: number
  /** Layout only. */
  className?: string
}

/** When a message was sent, in the viewer's zone. Left out of selections, so copied text stays clean. */
export function MessageTime({ sentAt, className }: MessageTimeProps) {
  if (!useHydrated()) return null
  const iso = new Date(sentAt).toISOString()
  return (
    <time
      dateTime={iso}
      className={cn(
        'text-caption whitespace-nowrap text-[var(--text-muted)] transition-opacity select-none',
        MESSAGE_HOVER_REVEAL_CLASS,
        className
      )}
    >
      {formatMomentShort(iso)}
    </time>
  )
}
