import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Principal } from '@sim/auth/principal'
import { listMyChatHistoryInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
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

/** Registers `list_my_chat_history`: the caller's own questions to Sim, oldest first. */
export function registerListMyChatHistoryTool(
  server: McpServer,
  { execute, principal, organizationId }: ChatHistoryToolContext
) {
  server.registerTool(
    'list_my_chat_history',
    {
      title: 'List my chat history',
      description:
        'List the questions you asked Sim between startDate (inclusive) and endDate (exclusive, at most 92 days later), oldest first: the Assistant, agent chats, the Slack app and this server’s chat tool. Each carries its time, a link to the conversation and, with includeAnswers, the start of the answer. Only your own conversations that still exist are listed. Follow nextCursor for the next page.',
      inputSchema: listMyChatHistoryInputSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) =>
      execute('list_my_chat_history', listMyChatHistory.operation, extra.signal, async (registry) =>
        projectResult(
          await listMyChatHistory.execute({
            principal,
            input: { ...listMyChatHistoryInputSchema.parse(input), organizationId },
          }),
          registry
        )
      )
  )
}
