'use client'

import { OverflowText } from '@sim/emcn'
import { type MothershipChatOwner, useMothershipChatName } from '@/hooks/queries/mothership-chats'

interface ChatHeaderProps {
  owner: MothershipChatOwner
  chatId?: string
}

/**
 * Every chat's top bar, workspace and organization alike: the chat's name in a button's regular
 * type and inset, so it starts where a breadcrumb's contents do, fading into a tooltip when it runs
 * long. New chat lives beside the sidebar's Chats; the panel toggle overlays this bar's end.
 */
export function ChatHeader({ owner, chatId }: ChatHeaderProps) {
  const name = useMothershipChatName(owner, chatId)
  return (
    <h1 className='flex min-h-5 min-w-0 flex-1 px-2 text-sm text-[var(--text-primary)]'>
      {name && <OverflowText label={name} />}
    </h1>
  )
}
