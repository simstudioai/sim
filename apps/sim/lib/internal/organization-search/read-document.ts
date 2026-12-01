import { readLiveDocumentMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { respondWithResultProvenance } from '@/lib/internal/organization-search/provenance'
import type { OrganizationSearchToolHandler } from '@/lib/internal/organization-search/types'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import { readOrganizationDocuments } from '@/lib/knowledge/application/organization-tools'

/** `read_document`, as the Search MCP tool of that name. */
export const readOrganizationDocument: OrganizationSearchToolHandler = async (call) => {
  const parsed = parseInternalOperationInput({ body: readLiveDocumentMcpSchema }, call.input)
  if (!parsed.success) return parsed.response
  const input = parsed.data.body
  // A document ID a run's secret filled is projected out of what the source returns.
  const modelInput = [input.documentId, input.documentIds].filter(Boolean)
  return respondWithResultProvenance(call, modelInput, (registry) =>
    readOrganizationDocuments({
      principal: call.principal,
      organizationId: call.principal.organizationId,
      input,
      registry,
      signal: call.signal,
      request: { headers: call.operation.headers },
      surface: 'workflow',
    })
  )
}
