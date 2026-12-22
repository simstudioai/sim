import { useCallback, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { type CopilotChatListItem, copilotChatsKeys } from '@/hooks/queries/copilot-chats'

interface UseCopilotChatSyncProps {
  workflowId: string | undefined
  /** The Chat tab is available, so an empty list means no chats rather than a list never read. */
  enabled: boolean
  /** The workflow's chats, or `undefined` until a read succeeds: only a read list can show a chat is gone. */
  chats: readonly CopilotChatListItem[] | undefined
  /** The chat the panel shows. */
  chatId: string | undefined
  /** The chat the conversation is in, which a first message creates. */
  resolvedChatId: string | undefined
  setChatId: (chatId: string | undefined) => void
}

/**
 * Keeps the panel's selected chat and the workflow's chat list in step: opens the latest chat once
 * per workflow, selects the chat a first message creates, and leaves one deleted elsewhere.
 */
export function useCopilotChatSync({
  workflowId,
  enabled,
  chats,
  chatId,
  resolvedChatId,
  setChatId,
}: UseCopilotChatSyncProps) {
  const queryClient = useQueryClient()
  const autoSelectAttemptedForRef = useRef<Set<string> | null>(null)
  const autoSelectAttemptedFor = (autoSelectAttemptedForRef.current ??= new Set())

  /**
   * Lists a chat this panel just created, then refreshes the list. It has to be listed before it is
   * selected: a selected chat missing from the list reads as deleted, and leaving it would clear
   * the running conversation from the screen.
   */
  const listChat = useCallback(
    (id: string) => {
      if (!workflowId) return
      const queryKey = copilotChatsKeys.list(workflowId)
      queryClient.setQueryData<CopilotChatListItem[]>(queryKey, (current = []) =>
        current.some((chat) => chat.id === id)
          ? current
          : [
              {
                id,
                title: null,
                workflowId,
                updatedAt: new Date().toISOString(),
                activeStreamId: null,
              },
              ...current,
            ]
      )
      void queryClient.invalidateQueries({ queryKey })
    },
    [workflowId, queryClient]
  )

  /** Keeps the latest chat from opening by itself, as when the open one is being deleted. */
  const skipAutoSelect = useCallback(() => {
    if (workflowId) autoSelectAttemptedForRef.current?.add(workflowId)
  }, [workflowId])

  useEffect(() => {
    if (!workflowId || !enabled || !chats) return
    if (chatId) {
      if (!chats.some((chat) => chat.id === chatId)) setChatId(undefined)
      return
    }
    if (autoSelectAttemptedFor.has(workflowId) || chats.length === 0) return
    autoSelectAttemptedFor.add(workflowId)
    setChatId(chats[0].id)
  }, [chats, chatId, workflowId, enabled, setChatId, autoSelectAttemptedFor])

  const previousResolvedRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    const previous = previousResolvedRef.current
    previousResolvedRef.current = resolvedChatId
    if (!resolvedChatId || resolvedChatId === previous || chatId) return
    listChat(resolvedChatId)
    setChatId(resolvedChatId)
  }, [resolvedChatId, chatId, listChat, setChatId])

  return { listChat, skipAutoSelect }
}
