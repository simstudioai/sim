import { searchExpertsInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import { respondWithResultProvenance } from '@/lib/internal/organization-search/provenance'
import type { OrganizationSearchToolHandler } from '@/lib/internal/organization-search/types'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import { searchExperts } from '@/lib/knowledge/application/experts'

/** `search_experts`, as the Search MCP and Assistant tool of that name. */
export const searchOrganizationExperts: OrganizationSearchToolHandler = async (call) => {
  const parsed = parseInternalOperationInput({ body: searchExpertsInputSchema }, call.input)
  if (!parsed.success) return parsed.response
  const input = parsed.data.body
  const { query, source, startDate, endDate, department, location } = input
  // Every argument a run's secret could fill is projected out of what the sources return.
  const modelInput = [query, source, startDate, endDate, department, location].filter(Boolean)
  return respondWithResultProvenance(call, modelInput, (registry) =>
    searchExperts.execute({
      principal: call.principal,
      input: {
        ...input,
        organizationId: call.principal.organizationId,
        surface: 'workflow',
        resultSecretRegistry: registry,
        signal: call.signal,
      },
      request: { headers: call.operation.headers },
    })
  )
}
