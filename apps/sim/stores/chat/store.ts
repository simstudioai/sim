import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { truncate } from '@sim/utils/string'
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { countLabel } from '@/lib/core/utils/count-label'
import { formatCsvValue, toCsvRow } from '@/lib/core/utils/csv'
import { saveBlob } from '@/lib/uploads/client/download'
import { registerUserDataReset } from '@/stores/user-data-reset-registry'
import type { ChatMessage, ChatState } from './types'
import { MAX_CHAT_HEIGHT, MAX_CHAT_WIDTH, MIN_CHAT_HEIGHT, MIN_CHAT_WIDTH } from './utils'

const logger = createLogger('ChatStore')

/**
 * Maximum number of messages to store across all workflows
 */
const MAX_MESSAGES = 50

function createInitialState() {
  return {
    isChatOpen: false,
    chatPosition: null,
    chatWidth: MIN_CHAT_WIDTH,
    chatHeight: MIN_CHAT_HEIGHT,
    messages: [],
    selectedWorkflowOutputs: {},
    conversationIds: {},
  } satisfies Pick<
    ChatState,
    | 'isChatOpen'
    | 'chatPosition'
    | 'chatWidth'
    | 'chatHeight'
    | 'messages'
    | 'selectedWorkflowOutputs'
    | 'conversationIds'
  >
}

/**
 * Floating chat store
 * Manages the open/close state, position, messages, and all chat functionality
 */
export const useChatStore = create<ChatState>()(
  devtools(
    persist(
      (set, get) => ({
        ...createInitialState(),

        setIsChatOpen: (open) => {
          set({ isChatOpen: open })
        },

        setChatPosition: (position) => {
          set({ chatPosition: position })
        },

        setChatDimensions: (dimensions) => {
          set({
            chatWidth: Math.max(MIN_CHAT_WIDTH, Math.min(MAX_CHAT_WIDTH, dimensions.width)),
            chatHeight: Math.max(MIN_CHAT_HEIGHT, Math.min(MAX_CHAT_HEIGHT, dimensions.height)),
          })
        },

        resetChatPosition: () => {
          set({ chatPosition: null })
        },

        addMessage: (message) => {
          set((state) => {
            const newMessage: ChatMessage = {
              ...message,
              id: (message as any).id ?? generateId(),
              timestamp: (message as any).timestamp ?? new Date().toISOString(),
            }

            const newMessages = [...state.messages, newMessage].slice(-MAX_MESSAGES)

            return { messages: newMessages }
          })
        },

        clearChat: (workflowId: string | null) => {
          set((state) => {
            const newState = {
              messages: state.messages.filter(
                (message) => !workflowId || message.workflowId !== workflowId
              ),
            }

            if (workflowId) {
              const newConversationIds = { ...state.conversationIds }
              newConversationIds[workflowId] = generateId()
              return {
                ...newState,
                conversationIds: newConversationIds,
              }
            }
            return {
              ...newState,
              conversationIds: {},
            }
          })
        },

        exportChatCSV: (workflowId: string) => {
          const messages = get().messages.filter((message) => message.workflowId === workflowId)

          if (messages.length === 0) {
            return
          }

          const headers = ['timestamp', 'type', 'content']

          const csvRows = [
            toCsvRow(headers),
            ...messages.map((message: ChatMessage) =>
              toCsvRow([
                formatCsvValue(message.timestamp),
                formatCsvValue(message.type),
                truncate(formatCsvValue(message.content), 2000),
              ])
            ),
          ]

          const csvContent = csvRows.join('\n')

          const now = new Date()
          const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const filename = `chat-${workflowId}-${timestamp}.csv`

          saveBlob(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }), filename)
        },

        setSelectedWorkflowOutput: (workflowId, outputIds) => {
          set((state) => {
            const newSelections = { ...state.selectedWorkflowOutputs }

            if (outputIds.length === 0) {
              delete newSelections[workflowId]
            } else {
              newSelections[workflowId] = [...new Set(outputIds)]
            }

            return { selectedWorkflowOutputs: newSelections }
          })
        },

        getSelectedWorkflowOutput: (workflowId) => {
          return get().selectedWorkflowOutputs[workflowId] || []
        },

        getConversationId: (workflowId) => {
          const state = get()
          if (!state.conversationIds[workflowId]) {
            return get().generateNewConversationId(workflowId)
          }
          return state.conversationIds[workflowId]
        },

        generateNewConversationId: (workflowId) => {
          const newId = generateId()
          set((state) => {
            const newConversationIds = { ...state.conversationIds }
            newConversationIds[workflowId] = newId
            return { conversationIds: newConversationIds }
          })
          return newId
        },

        appendMessageContent: (messageId, content) => {
          logger.debug('[ChatStore] appendMessageContent called', {
            messageId,
            contentLength: content.length,
            content: content.substring(0, 30),
          })
          set((state) => {
            const message = state.messages.find((m) => m.id === messageId)
            if (!message) {
              logger.warn('[ChatStore] Message not found for appending', { messageId })
            }

            const newMessages = state.messages.map((message) => {
              if (message.id === messageId) {
                const newContent =
                  typeof message.content === 'string'
                    ? message.content + content
                    : message.content
                      ? String(message.content) + content
                      : content
                logger.debug('[ChatStore] Updated message content', {
                  messageId,
                  oldLength: typeof message.content === 'string' ? message.content.length : 0,
                  newLength: newContent.length,
                  addedLength: content.length,
                })
                return {
                  ...message,
                  content: newContent,
                }
              }
              return message
            })

            return { messages: newMessages }
          })
        },

        setMessageContent: (messageId, content) => {
          set((state) => ({
            messages: state.messages.map((message) =>
              message.id === messageId ? { ...message, content } : message
            ),
          }))
        },

        finalizeMessageStream: (messageId) => {
          set((state) => {
            const newMessages = state.messages.map((message) => {
              if (message.id === messageId) {
                const { isStreaming, ...rest } = message
                return rest
              }
              return message
            })

            return { messages: newMessages }
          })
        },

        reset: () => set(createInitialState()),
      }),
      {
        name: 'chat-store',
        version: 3,
        /**
         * v0 stored messages newest-first; v1 stores them in insertion
         * (chronological) order, which consumers render without sorting. v2 raised the minimum
         * width, so a narrower stored width grows to it. v3 clears the "Uploaded N files" text a
         * file-only send used to store in place of a message, which now stores none. Only text
         * naming the message's own attachment count is cleared: the same words typed with those
         * files said nothing the attachments do not show.
         */
        migrate: (persistedState, version) => {
          let state = persistedState
          if ((version ?? 0) < 1) {
            const v0 = state as { messages?: ChatMessage[] } | null
            state = { ...v0, messages: [...(v0?.messages ?? [])].reverse() }
          }
          if ((version ?? 0) < 2) {
            const v1 = state as { chatWidth?: number } | null
            state = { ...v1, chatWidth: Math.max(MIN_CHAT_WIDTH, v1?.chatWidth ?? MIN_CHAT_WIDTH) }
          }
          if ((version ?? 0) < 3) {
            const v2 = state as { messages?: ChatMessage[] } | null
            state = {
              ...v2,
              messages: (v2?.messages ?? []).map((message) =>
                message.type === 'user' &&
                message.attachments?.length &&
                message.content === `Uploaded ${countLabel(message.attachments.length, 'file')}`
                  ? { ...message, content: '' }
                  : message
              ),
            }
          }
          return state
        },
        /**
         * Persist only the durable chat state — message history (with transient
         * blob `previewUrl`s stripped since they are not valid across reloads),
         * per-workflow output selections and conversation ids, and the floating
         * chat's open state, position, and dimensions. Actions and any transient
         * UI flags are intentionally excluded.
         */
        partialize: (state) => ({
          isChatOpen: state.isChatOpen,
          chatPosition: state.chatPosition,
          chatWidth: state.chatWidth,
          chatHeight: state.chatHeight,
          selectedWorkflowOutputs: state.selectedWorkflowOutputs,
          conversationIds: state.conversationIds,
          messages: state.messages.map((msg) => ({
            ...msg,
            attachments: msg.attachments?.map((att) => ({
              ...att,
              previewUrl: undefined,
            })),
          })),
        }),
      }
    )
  )
)

registerUserDataReset('chat', () => useChatStore.getState().reset())
