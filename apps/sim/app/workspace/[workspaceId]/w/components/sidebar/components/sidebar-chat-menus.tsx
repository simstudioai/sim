import { ContextMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/context-menu/context-menu'
import { DeleteModal } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/workflow-list/components/delete-modal/delete-modal'
import type { useSidebarChatActions } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks/use-sidebar-chat-actions'

interface SidebarChatMenusProps {
  actions: ReturnType<typeof useSidebarChatActions>
}

/**
 * The chat rows' context menu and delete confirm, for both sidebars. Any member may rename or
 * delete their own chats, so neither is gated on role.
 */
export function SidebarChatMenus({ actions }: SidebarChatMenusProps) {
  const { menu, rename, selectedChat } = actions
  return (
    <>
      <ContextMenu
        isOpen={menu.isOpen}
        position={menu.position}
        menuRef={menu.menuRef}
        onClose={menu.closeMenu}
        onOpenInNewTab={actions.openInNewTab}
        onMarkAsRead={actions.markRead}
        onMarkAsUnread={actions.markUnread}
        onTogglePin={actions.togglePin}
        onRename={actions.startRename}
        renameInputRef={rename.inputRef}
        onDelete={actions.startDelete}
        showOpenInNewTab={Boolean(selectedChat)}
        showMarkAsRead={Boolean(selectedChat?.isUnread)}
        showMarkAsUnread={Boolean(selectedChat) && !selectedChat?.isUnread}
        showPin={Boolean(selectedChat)}
        isPinned={Boolean(selectedChat?.isPinned)}
        showRename={Boolean(selectedChat)}
        showDelete={actions.selectedCount > 0}
        selectedCount={actions.selectedCount}
      />
      <DeleteModal
        open={actions.chatsToDelete.length > 0}
        onOpenChange={(open) => !open && actions.cancelDelete()}
        onConfirm={actions.confirmDelete}
        isDeleting={actions.isDeleting}
        itemType='chat'
        itemName={actions.chatsToDelete.map((chat) => chat.name)}
      />
    </>
  )
}
