import { liveSearchMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { respondWithResultProvenance } from '@/lib/internal/organization-search/provenance'
import type { OrganizationSearchToolHandler } from '@/lib/internal/organization-search/types'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import { searchOrganizationSources } from '@/lib/knowledge/application/organization-tools'

/** `search`, as the Search MCP tool of that name. */
export const searchOrganization: OrganizationSearchToolHandler = async (call) => {
  const parsed = parseInternalOperationInput({ body: liveSearchMcpSchema }, call.input)
  if (!parsed.success) return parsed.response
  const input = parsed.data.body
  // Every argument a run's secret could fill is projected out of what the sources return.
  const { query, source, involving, nativeQueries, documentIds } = input
  const modelInput = [query, source, involving, nativeQueries, documentIds].filter(Boolean)
  return respondWithResultProvenance(call, modelInput, (registry) =>
    searchOrganizationSources({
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
