'use client'

import { cn } from '@sim/emcn'
import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'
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
        `px-[5px] text-caption leading-[18px] whitespace-nowrap ${QUIET_TEXT_CLASS} transition-opacity select-none`,
        MESSAGE_HOVER_REVEAL_CLASS,
        className
      )}
    >
      {formatMomentShort(iso)}
    </time>
  )
}
