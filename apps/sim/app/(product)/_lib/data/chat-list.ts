'use client'

import { useCallback, useMemo } from 'react'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryClient } from '@tanstack/react-query'
import { useFeatureFlag } from '@/lib/core/config/feature-flags-context'
import { toast } from '@/lib/toast/sink'
import type { ShellChatActions } from '@/app/(product)/_lib/data/models/shell'
import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { canOpenOrganizationChat } from '@/app/(product)/_lib/shared/chat-open'
import {
  MothershipChatDeleteError,
  mothershipChatHistoryQueryOptions,
  useDeleteMothershipChat,
  useDeleteMothershipChats,
  useMarkMothershipChatRead,
  useMarkMothershipChatUnread,
  useRenameMothershipChat,
  useSetMothershipChatPinned,
} from '@/hooks/queries/mothership-chats'
import { prefetchQueryOnIntent } from '@/hooks/queries/utils/prefetch-query-on-intent'

const CHAT_PREFETCH_DWELL_MS = 80

/** Whether the chat routes would open this chat for the viewer: {@link canOpenOrganizationChat}. */
export function useCanOpenOrganizationChat() {
  const organization = useOrganization()
  const planEnabled = useFeatureFlag('mothership-plan-mode')
  return useCallback(
    ({ mode }: { mode?: string }) => canOpenOrganizationChat(organization, planEnabled, mode),
    [organization, planEnabled]
  )
}

/** The legacy sidebar's chat mutations, for one organization's list. */
export function useChatListActions(organizationId: string): ShellChatActions {
  const owner = { organizationId }
  const queryClient = useQueryClient()
  const { mutateAsync: deleteChat } = useDeleteMothershipChat(owner)
  const { mutateAsync: deleteChats } = useDeleteMothershipChats(owner)
  const { mutateAsync: renameChat } = useRenameMothershipChat(owner)
  const { mutate: pinChat } = useSetMothershipChatPinned(owner)
  const { mutate: readChat } = useMarkMothershipChatRead(owner)
  const { mutate: unreadChat } = useMarkMothershipChatUnread(owner)
  return useMemo<ShellChatActions>(() => {
    const reportFailure = { onError: (error: Error) => void toast.error(error.message) }
    return {
      removeLabel: 'Delete',
      removeDetail: (count) =>
        `You can restore ${count === 1 ? 'it' : 'them'} from Recently deleted in Settings.`,
      rename: (chatId, title) => renameChat({ chatId, title }),
      async remove(ids) {
        try {
          if (ids.length === 1) await deleteChat(ids[0])
          else await deleteChats([...ids])
          return { removedIds: ids }
        } catch (error) {
          return {
            removedIds: error instanceof MothershipChatDeleteError ? error.deletedChatIds : [],
            failure: getErrorMessage(error, 'Failed to delete'),
          }
        }
      },
      setPinned: (chatId, pinned) => pinChat({ chatId, pinned }, reportFailure),
      setRead: (chatId, read) =>
        read ? readChat(chatId, reportFailure) : unreadChat(chatId, reportFailure),
      prefetch({ id, mode }) {
        if (mode === 'assistant') return () => {}
        const options = mothershipChatHistoryQueryOptions(id)
        const timer = setTimeout(() => {
          if (queryClient.getQueryData(options.queryKey) === undefined)
            prefetchQueryOnIntent(queryClient, options)
        }, CHAT_PREFETCH_DWELL_MS)
        return () => clearTimeout(timer)
      },
    }
  }, [queryClient, deleteChat, deleteChats, renameChat, pinChat, readChat, unreadChat])
}
