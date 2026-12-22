import type { ReactNode } from 'react'
import { cn } from '@sim/emcn'

type InlineNoticeIntent = 'neutral' | 'warning' | 'danger'

/** The tint behind the notice and the ink of its title; the message stays body text for contrast. */
const INTENT_CLASS: Record<InlineNoticeIntent, { fill: string; title: string }> = {
  neutral: { fill: 'bg-[var(--surface-5)]', title: 'text-[var(--text-primary)]' },
  warning: {
    fill: 'bg-[color-mix(in_srgb,var(--warning)_10%,transparent)]',
    title: 'text-[var(--warning)]',
  },
  danger: {
    fill: 'bg-[color-mix(in_srgb,var(--text-error)_10%,transparent)]',
    title: 'text-[var(--text-error)]',
  },
}

interface InlineNoticeProps {
  message: ReactNode
  title?: ReactNode
  intent?: InlineNoticeIntent
  /** Small buttons at the notice's end, such as Retry. */
  action?: ReactNode
  /**
   * How a notice that appears in response to something live is announced. Left unset for notices
   * that are part of a transcript, which would otherwise be read out again on every load.
   */
  announce?: 'alert' | 'status'
  className?: string
}

/** A persistent message in the page flow: a tinted block, titled in the intent's ink. */
export function InlineNotice({
  message,
  title,
  intent = 'neutral',
  action,
  announce,
  className,
}: InlineNoticeProps) {
  const { fill, title: titleInk } = INTENT_CLASS[intent]
  return (
    <div
      role={announce}
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 rounded-[6px] p-2 text-sm leading-5 break-words text-[var(--text-primary)]',
        fill,
        className
      )}
    >
      <div className='grid min-w-[min(100%,12rem)] flex-1 gap-[2px]'>
        {title && <span className={titleInk}>{title}</span>}
        <span>{message}</span>
      </div>
      {action && <div className='flex max-w-full shrink-0 items-center gap-[2px]'>{action}</div>}
    </div>
  )
}
