import type { ReactNode } from 'react'
import { cn, OverflowText, Spinner } from '@sim/emcn'

interface ConversationListItemProps {
  title: string
  isActive?: boolean
  isUnread?: boolean
  className?: string
  titleClassName?: string
  actions?: ReactNode
}

export function ConversationListItem({
  title,
  isActive = false,
  isUnread = false,
  className,
  titleClassName,
  actions,
}: ConversationListItemProps) {
  return (
    <div className={cn('flex w-full min-w-0 items-center gap-2', className)}>
      <OverflowText label={title} className={cn('flex-1', titleClassName)} />
      {isActive ? (
        <Spinner />
      ) : isUnread ? (
        <span
          aria-hidden='true'
          className='size-[6px] shrink-0 rounded-full bg-[var(--brand-accent)]'
        />
      ) : null}
      {actions && <div className='ml-auto flex shrink-0 items-center'>{actions}</div>}
    </div>
  )
}
