import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiClientError } from '@/lib/api/client/errors'
import { requestJson } from '@/lib/api/client/request'
import {
  type CopilotChatListItem,
  deleteCopilotChatContract,
  listCopilotChatsContract,
} from '@/lib/api/contracts/copilot'
import { useMothershipDraftsStore } from '@/stores/mothership-drafts/store'

export type { CopilotChatListItem }

export const copilotChatsKeys = {
  all: ['copilot-chats'] as const,
  lists: () => [...copilotChatsKeys.all, 'list'] as const,
  list: (workflowId?: string) => [...copilotChatsKeys.lists(), workflowId ?? ''] as const,
}

const COPILOT_CHAT_LIST_STALE_TIME = 30 * 1000

async function fetchCopilotChats(
  workflowId: string,
  signal?: AbortSignal
): Promise<CopilotChatListItem[]> {
  const data = await requestJson(listCopilotChatsContract, { query: {}, signal })
  return data.chats.filter((c) => c.workflowId === workflowId)
}

/**
 * Workflow-scoped copilot chat list. Each workflowId has its own cache entry
 * so switching workflows reads the right list synchronously instead of
 * showing the previous workflow's chats during the refetch.
 */
export function useCopilotChats(workflowId?: string) {
  return useQuery<CopilotChatListItem[]>({
    queryKey: copilotChatsKeys.list(workflowId),
    queryFn: workflowId ? ({ signal }) => fetchCopilotChats(workflowId, signal) : skipToken,
    staleTime: COPILOT_CHAT_LIST_STALE_TIME,
    /** The panel opens on the latest chat, so a failed read must recover without a visit to history. */
    retryOnMount: true,
  })
}

interface DeleteCopilotChatVariables {
  chatId: string
  /** Workflow whose chat list drops the chat, captured when the delete starts. */
  workflowId?: string
  /** Persisted composer draft to prune once the chat is gone. */
  draftKey?: string
}

/** Deletes a workflow copilot chat, prunes its draft, and refreshes its workflow's chat list. */
export function useDeleteCopilotChat() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ chatId }: DeleteCopilotChatVariables) => {
      try {
        await requestJson(deleteCopilotChatContract, { body: { chatId } })
      } catch (error) {
        // Deleted elsewhere between the route's lookup and its delete: the chat is gone either way.
        if (error instanceof ApiClientError && error.status === 404) return
        throw error
      }
    },
    onSuccess: (_data, { workflowId, draftKey }) => {
      // The draft store is persisted, so an unpruned key survives forever.
      if (draftKey) useMothershipDraftsStore.getState().clearDraft(draftKey)
      return queryClient.invalidateQueries({ queryKey: copilotChatsKeys.list(workflowId) })
    },
  })
}
