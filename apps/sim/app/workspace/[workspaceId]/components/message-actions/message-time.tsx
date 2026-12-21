'use client'

import { cn } from '@sim/emcn'
import { useHydrated } from '@/hooks/use-hydrated'

const CLOCK_FORMAT = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

interface MessageTimeProps {
  /** Epoch ms. */
  sentAt: number
  /** Layout only. */
  className?: string
}

/** A message's clock time in the viewer's zone, shown while its `group/msg` row is hovered or focused. */
export function MessageTime({ sentAt, className }: MessageTimeProps) {
  if (!useHydrated()) return null
  return (
    <time
      dateTime={new Date(sentAt).toISOString()}
      className={cn(
        'text-caption whitespace-nowrap text-[var(--text-muted)] transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/msg:opacity-100 [@media(hover:hover)]:group-hover/msg:opacity-100',
        className
      )}
    >
      {CLOCK_FORMAT.format(sentAt)}
    </time>
  )
}
