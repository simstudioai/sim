import { listMyActivityMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { respondWithResultProvenance } from '@/lib/internal/organization-search/provenance'
import type { OrganizationSearchToolHandler } from '@/lib/internal/organization-search/types'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import { listMyActivity } from '@/lib/sim-search/live/activity'

/** `list_my_activity`, as the Search MCP and Assistant tool of that name. */
export const listOrganizationActivity: OrganizationSearchToolHandler = async (call) => {
  const parsed = parseInternalOperationInput({ body: listMyActivityMcpSchema }, call.input)
  if (!parsed.success) return parsed.response
  const input = parsed.data.body
  return respondWithResultProvenance(call, undefined, (registry) =>
    listMyActivity.execute({
      principal: call.principal,
      input: {
        ...input,
        organizationId: call.principal.organizationId,
        resultSecretRegistry: registry,
        signal: call.signal,
      },
      request: { headers: call.operation.headers },
    })
  )
}
