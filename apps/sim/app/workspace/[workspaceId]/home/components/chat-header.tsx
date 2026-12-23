'use client'

import { Chip } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { type MothershipChatOwner, useMothershipChatName } from '@/hooks/queries/mothership-chats'

interface ChatHeaderProps {
  owner: MothershipChatOwner
  chatId?: string
  /** Starts over; without it the bar shows the name alone. */
  onNew?: () => void
  newPending?: boolean
}

/**
 * Every chat's top bar, workspace and organization alike: the chat's name, then New. The panel
 * toggle overlays its end.
 */
export function ChatHeader({ owner, chatId, onNew, newPending = false }: ChatHeaderProps) {
  const name = useMothershipChatName(owner, chatId)
  return (
    <>
      <h1 className='min-h-5 min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]'>
        {name}
      </h1>
      {onNew && (
        <Chip
          leftIcon={Plus}
          aria-label='New chat'
          disabled={newPending}
          mobileCompact
          onClick={onNew}
        >
          <span className='hidden md:inline'>New chat</span>
          <span className='md:hidden'>New</span>
        </Chip>
      )}
    </>
  )
}
