import type { ReactNode } from 'react'
import { cn, OverflowText } from '@sim/emcn'
import { chatStatusIndicator } from '@/app/workspace/[workspaceId]/components/chat-status-indicator'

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
      {chatStatusIndicator({ isActive, isUnread })}
      {actions && <div className='ml-auto flex shrink-0 items-center'>{actions}</div>}
    </div>
  )
}
