'use client'

import { useMemo } from 'react'
import { cn, OverflowText, RowActionsTrigger } from '@sim/emcn'
import {
  organizationChatDeleteRedirect,
  organizationChatHref,
} from '@/app/o/[organizationId]/components/organization-sidebar/hooks/use-organization-chats'
import { SidebarChatMenus } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-chat-menus'
import { SidebarRenameInput } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/sidebar-rename-row'
import { useSidebarChatActions } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks/use-sidebar-chat-actions'
import { type MothershipChatOwner, useMothershipChatName } from '@/hooks/queries/mothership-chats'

interface ChatHeaderProps {
  owner: MothershipChatOwner
  chatId?: string
}

/**
 * Every chat's top bar, workspace and organization alike: the chat's name in a button's regular
 * type and inset, so it starts where a breadcrumb's contents do, fading into a tooltip when it runs
 * long. Once the chat is listed, its `⋯` opens the sidebar row's own menu (pin, rename in place,
 * delete). New chat lives beside the sidebar's Chats; the panel toggle overlays this bar's end.
 */
export function ChatHeader({ owner, chatId }: ChatHeaderProps) {
  const { name, chat } = useMothershipChatName(owner, chatId)
  const organizationId = typeof owner === 'object' ? owner.organizationId : undefined
  const workspaceId = typeof owner === 'string' ? owner : undefined
  const chats = useMemo(
    () =>
      chat
        ? [
            {
              ...chat,
              href: organizationId
                ? organizationChatHref(organizationId, chat)
                : `/workspace/${workspaceId}/chat/${chat.id}`,
            },
          ]
        : [],
    [chat, organizationId, workspaceId]
  )
  const actions = useSidebarChatActions({
    owner,
    chats,
    getDeleteRedirect: (deletedChat) =>
      organizationId
        ? organizationChatDeleteRedirect(organizationId, deletedChat.href)
        : `/workspace/${workspaceId}/home`,
  })
  const { rename } = actions
  const listedChat = chats.at(0)
  const renamingChat = listedChat?.id === rename.editingId ? listedChat : undefined

  return (
    <div
      data-item-id={listedChat?.id}
      className='flex min-h-5 min-w-0 flex-1 items-center gap-1 px-2'
    >
      <h1
        className={cn('flex min-w-0 text-sm text-[var(--text-primary)]', renamingChat && 'flex-1')}
      >
        {renamingChat ? (
          <SidebarRenameInput
            ref={rename.inputRef}
            aria-label={`Rename chat ${renamingChat.name}`}
            value={rename.editValue}
            onChange={(event) => rename.setEditValue(event.target.value)}
            onKeyDown={rename.handleKeyDown}
            onBlur={() => void rename.submitRename()}
            saving={rename.isSaving}
          />
        ) : (
          name && <OverflowText label={name} />
        )}
      </h1>
      {listedChat && !renamingChat && (
        <RowActionsTrigger
          aria-label={`Actions for ${listedChat.name}`}
          aria-haspopup='menu'
          aria-expanded={actions.menuOpenChatId === listedChat.id}
          onPointerDown={actions.onMorePointerDown}
          onClick={(event) => actions.onMoreClick(event, listedChat.id)}
        />
      )}
      <SidebarChatMenus actions={actions} />
    </div>
  )
}
