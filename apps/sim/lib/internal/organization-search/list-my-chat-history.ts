import { listMyChatHistoryMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { respondWithResultProvenance } from '@/lib/internal/organization-search/provenance'
import type { OrganizationSearchToolHandler } from '@/lib/internal/organization-search/types'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import { listMyChatHistory } from '@/lib/knowledge/application/chat-history'

/** `list_my_chat_history`, as the Search MCP and Assistant tool of that name: the run's person's own questions. */
export const listOrganizationChatHistory: OrganizationSearchToolHandler = async (call) => {
  const parsed = parseInternalOperationInput({ body: listMyChatHistoryMcpSchema }, call.input)
  if (!parsed.success) return parsed.response
  return respondWithResultProvenance(call, undefined, () =>
    listMyChatHistory.execute({
      principal: call.principal,
      input: { ...parsed.data.body, organizationId: call.principal.organizationId },
    })
  )
}
