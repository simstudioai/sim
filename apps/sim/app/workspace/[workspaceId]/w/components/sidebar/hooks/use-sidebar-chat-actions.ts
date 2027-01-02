import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { toastError } from '@/lib/api/client/error-toast'
import { useChatSelection } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks/use-chat-selection'
import { useHoverMenu } from '@/app/workspace/[workspaceId]/w/components/sidebar/hooks/use-hover-menu'
import {
  MothershipChatDeleteError,
  type MothershipChatOwner,
  useDeleteMothershipChat,
  useDeleteMothershipChats,
  useMarkMothershipChatRead,
  useMarkMothershipChatUnread,
  useRenameMothershipChat,
  useSetMothershipChatPinned,
} from '@/hooks/queries/mothership-chats'
import { useContextMenu } from '@/hooks/use-context-menu'
import { useInlineRename } from '@/hooks/use-inline-rename'
import { useFolderStore } from '@/stores/folders/store'

interface SidebarChat {
  id: string
  name: string
  href: string
  isUnread?: boolean
  isPinned?: boolean
}

interface UseSidebarChatActionsProps<T extends SidebarChat> {
  /** Whose chats these are: a workspace id, or `{ organizationId }`. */
  owner: MothershipChatOwner
  chats: T[]
  /** Where to go when the chat open in the page is deleted. */
  getDeleteRedirect: (deletedChat: T) => string
}

/**
 * The chat rows' menu for both sidebars: the selection it acts on, rename, pin, mark read or
 * unread, open in a new tab, and delete (leaving the page when the open chat goes). Every failure
 * toasts.
 */
export function useSidebarChatActions<T extends SidebarChat>({
  owner,
  chats,
  getDeleteRedirect,
}: UseSidebarChatActionsProps<T>) {
  const router = useRouter()
  const deleteChat = useDeleteMothershipChat(owner)
  const deleteChats = useDeleteMothershipChats(owner)
  const isDeleting = deleteChat.isPending || deleteChats.isPending
  const { mutateAsync: renameChat } = useRenameMothershipChat(owner)
  const { mutate: pinChat } = useSetMothershipChatPinned(owner)
  const { mutate: readChat } = useMarkMothershipChatRead(owner)
  const { mutate: unreadChat } = useMarkMothershipChatUnread(owner)
  const menu = useContextMenu()
  const hover = useHoverMenu()
  const chatIds = useMemo(() => chats.map((chat) => chat.id), [chats])
  const { selectedChats, handleChatClick } = useChatSelection({ chatIds })
  const [menuSelection, setMenuSelection] = useState<{
    chatId: string
    chatIds: string[]
  } | null>(null)
  const [chatIdsToDelete, setChatIdsToDelete] = useState<string[]>([])
  const deleteTargetIds = new Set(chatIdsToDelete)
  const chatsToDelete = chats.filter((chat) => deleteTargetIds.has(chat.id))
  const selectedChat =
    menuSelection?.chatIds.length === 1
      ? chats.find((chat) => chat.id === menuSelection.chatId)
      : undefined
  const rename = useInlineRename({
    onSave: async (chatId, title) => {
      try {
        await renameChat({ chatId, title })
      } catch (error) {
        toastError("Couldn't rename chat", error)
        throw error
      }
    },
  })

  /** Keep the parent flyout open while its nested menu or rename field owns focus. */
  useEffect(() => {
    hover.setLocked(menu.isOpen || rename.editingId !== null)
  }, [menu.isOpen, rename.editingId, hover.setLocked])

  const captureSelection = useCallback(
    (chatId: string) => {
      const { selectedChats, selectChatOnly } = useFolderStore.getState()
      if (selectedChats.has(chatId)) {
        setMenuSelection({ chatId, chatIds: chatIds.filter((id) => selectedChats.has(id)) })
      } else {
        selectChatOnly(chatId)
        setMenuSelection({ chatId, chatIds: [chatId] })
      }
    },
    [chatIds]
  )

  const onContextMenu = useCallback(
    (event: React.MouseEvent, chatId: string) => {
      captureSelection(chatId)
      hover.setLocked(true)
      menu.preventDismiss()
      menu.handleContextMenu(event)
    },
    [captureSelection, hover.setLocked, menu.preventDismiss, menu.handleContextMenu]
  )

  const menuOpenChatId = menu.isOpen ? (menuSelection?.chatId ?? null) : null
  /** Read through a ref so the row handlers stay stable and memoized rows skip menu toggles. */
  const menuOpenChatIdRef = useRef(menuOpenChatId)
  useEffect(() => {
    menuOpenChatIdRef.current = menuOpenChatId
  }, [menuOpenChatId])

  const onMorePointerDown = useCallback(() => {
    if (menuOpenChatIdRef.current !== null) menu.preventDismiss()
  }, [menu.preventDismiss])

  const onMoreClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>, chatId: string) => {
      if (menuOpenChatIdRef.current === chatId) {
        menu.closeMenu()
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      captureSelection(chatId)
      hover.setLocked(true)
      menu.openMenuAt({ x: rect.right, y: rect.top })
    },
    [menu.closeMenu, menu.openMenuAt, hover.setLocked, captureSelection]
  )

  const chatId = selectedChat?.id
  const chatName = selectedChat?.name
  const chatHref = selectedChat?.href
  const chatPinned = selectedChat?.isPinned

  const startDelete = useCallback(() => {
    setChatIdsToDelete(menuSelection?.chatIds ?? [])
  }, [menuSelection])

  const cancelDelete = useCallback(() => {
    if (!isDeleting) setChatIdsToDelete([])
  }, [isDeleting])

  const confirmDelete = useCallback(() => {
    if (chatsToDelete.length === 0 || isDeleting) return
    const redirectIfDeleted = (ids: string[]) => {
      const current = chats.find(
        (chat) => ids.includes(chat.id) && window.location.pathname === chat.href
      )
      if (current) router.push(getDeleteRedirect(current))
    }
    const options = {
      onSuccess: () => {
        setChatIdsToDelete([])
        useFolderStore.getState().clearChatSelection()
        redirectIfDeleted(chatIdsToDelete)
      },
      onError: (error: Error) => {
        if (error instanceof MothershipChatDeleteError) {
          const deletedIds = new Set(error.deletedChatIds)
          setChatIdsToDelete((ids) => ids.filter((id) => !deletedIds.has(id)))
          redirectIfDeleted(error.deletedChatIds)
        }
        toastError(
          chatsToDelete.length === 1 ? "Couldn't delete chat" : "Couldn't delete chats",
          error
        )
      },
    }
    if (chatsToDelete.length === 1) {
      deleteChat.mutate(chatsToDelete[0].id, options)
    } else {
      deleteChats.mutate(
        chatsToDelete.map((chat) => chat.id),
        options
      )
    }
  }, [
    chatIdsToDelete,
    chats,
    chatsToDelete,
    deleteChat.mutate,
    deleteChats.mutate,
    getDeleteRedirect,
    isDeleting,
    router,
  ])

  const startRename = useCallback(() => {
    if (chatId && chatName !== undefined) rename.startRename(chatId, chatName)
  }, [chatId, chatName, rename.startRename])

  const togglePin = useCallback(() => {
    if (!chatId) return
    pinChat(
      { chatId, pinned: !chatPinned },
      {
        onError: (error) =>
          toastError(chatPinned ? "Couldn't unpin chat" : "Couldn't pin chat", error),
      }
    )
  }, [chatId, chatPinned, pinChat])

  const markRead = useCallback(() => {
    if (!chatId) return
    readChat(chatId, {
      onError: (error) => toastError("Couldn't mark chat as read", error),
    })
  }, [chatId, readChat])

  const markUnread = useCallback(() => {
    if (!chatId) return
    unreadChat(chatId, {
      onError: (error) => toastError("Couldn't mark chat as unread", error),
    })
  }, [chatId, unreadChat])

  const openInNewTab = useCallback(() => {
    if (chatHref) window.open(chatHref, '_blank', 'noopener,noreferrer')
  }, [chatHref])

  return {
    menu,
    hover,
    rename,
    selectedChat,
    selectedChats,
    handleChatClick,
    menuOpenChatId,
    selectedCount: menuSelection?.chatIds.length ?? 0,
    onContextMenu,
    onMorePointerDown,
    onMoreClick,
    startRename,
    chatsToDelete,
    isDeleting,
    startDelete,
    cancelDelete,
    confirmDelete,
    togglePin,
    markRead,
    markUnread,
    openInNewTab,
  }
}
