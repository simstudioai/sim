'use client'

import { Chip, OverflowText } from '@sim/emcn'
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
 * Every chat's top bar, workspace and organization alike: the chat's name in a button's regular
 * type and inset, so it starts where a breadcrumb's contents do, fading into a tooltip when it runs
 * long, then New. The panel toggle overlays its end.
 */
export function ChatHeader({ owner, chatId, onNew, newPending = false }: ChatHeaderProps) {
  const name = useMothershipChatName(owner, chatId)
  return (
    <>
      <h1 className='flex min-h-5 min-w-0 flex-1 px-2 text-sm text-[var(--text-primary)]'>
        {name && <OverflowText label={name} />}
      </h1>
      {onNew && (
        <Chip
          leftIcon={Plus}
          aria-label='New chat'
          disabled={newPending}
          disabledReason='Starting a new chat'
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
