import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Principal } from '@sim/auth/principal'
import { listMyChatHistoryMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { listMyChatHistory } from '@/lib/knowledge/application/chat-history'
import {
  KNOWLEDGE_MCP_READ_ONLY,
  type KnowledgeMcpToolRunner,
  projectResult,
} from '@/lib/knowledge/mcp/tool-runner'

interface ChatHistoryToolContext {
  execute: KnowledgeMcpToolRunner
  principal: Principal
  organizationId: string
}

/** Registers `list_my_chat_history`: the caller's own questions to Sim, newest first by default. */
export function registerListMyChatHistoryTool(
  server: McpServer,
  { execute, principal, organizationId }: ChatHistoryToolContext
) {
  server.registerTool(
    'list_my_chat_history',
    {
      title: 'List my chat history',
      description:
        'List the questions you asked Sim between startDate (inclusive, 7 days before endDate by default) and endDate (exclusive, now by default; at most 92 days apart), newest first unless sortBy is oldest: the Assistant, agent chats, the Slack app and this server’s chat tool. Each carries its time, a link to the conversation and, with includeAnswers, the start of the answer. Only your own conversations that still exist are listed. The first page carries total, the number of questions in the window; follow nextCursor for the next page. Pass a question’s chatId to chat to follow up on it.',
      inputSchema: listMyChatHistoryMcpSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) =>
      execute('list_my_chat_history', listMyChatHistory.operation, extra.signal, async (registry) =>
        projectResult(
          await listMyChatHistory.execute({
            principal,
            input: { ...listMyChatHistoryMcpSchema.parse(input), organizationId },
          }),
          registry
        )
      )
  )
}
