import { createLogger } from '@sim/logger'
import { z } from 'zod'
import { listMyChatHistoryInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import { getValidationErrorMessage } from '@/lib/api/server/validation'
import { messageForCopilotApplicationError } from '@/lib/mothership/application/errors'
import { executeCopilotChatHistoryRead } from '@/lib/mothership/application/execute-chat-history-use-case'
import type { BaseServerTool, ServerToolContext } from '@/lib/mothership/tools/server/base-tool'

const logger = createLogger('ListMyChatHistoryTool')

/** `list_my_chat_history` for the organization Assistant: the Search MCP tool of that name. */
export const listMyChatHistoryServerTool: BaseServerTool = {
  name: 'list_my_chat_history',
  contentUse: 'none',
  inputSchema: listMyChatHistoryInputSchema,
  async execute(raw, context?: ServerToolContext) {
    if (!context?.organizationId)
      return {
        success: false,
        message: 'Chat history is available only in organization conversations.',
      }
    try {
      const data = await executeCopilotChatHistoryRead(
        context,
        listMyChatHistoryInputSchema.parse(raw)
      )
      return { success: true, data }
    } catch (error) {
      if (error instanceof z.ZodError)
        return {
          success: false,
          message: getValidationErrorMessage(error, 'Invalid chat history arguments'),
        }
      logger.error('Chat history lookup failed', { error })
      return {
        success: false,
        message: messageForCopilotApplicationError(error, 'Chat history lookup failed'),
      }
    }
  },
}
