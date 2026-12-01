import { searchPeopleInputSchema } from '@/lib/api/contracts/mothership-assistant-tools'
import { respondWithResultProvenance } from '@/lib/internal/organization-search/provenance'
import type { OrganizationSearchToolHandler } from '@/lib/internal/organization-search/types'
import { parseInternalOperationInput } from '@/lib/internal/tool-operations/parse-contract-input'
import { findDirectoryPeople, readDirectoryPerson } from '@/lib/people/directory-lookup'

/** `search_people`, as the Search MCP and Assistant tool of that name. */
export const searchOrganizationPeople: OrganizationSearchToolHandler = async (call) => {
  const parsed = parseInternalOperationInput({ body: searchPeopleInputSchema }, call.input)
  if (!parsed.success) return parsed.response
  const { personId, ...listing } = parsed.data.body
  const scope = {
    principal: call.principal,
    organizationId: call.principal.organizationId,
    request: { headers: call.operation.headers },
  }
  const { query, name, email, title, department, location, managerPersonId } = listing
  /** Every argument a run's secret could fill is projected out of what the directory returns. */
  const modelInput = [
    query,
    name,
    email,
    title,
    department,
    location,
    managerPersonId,
    personId,
  ].filter(Boolean)
  return respondWithResultProvenance(call, modelInput, async () =>
    personId
      ? readDirectoryPerson({ ...scope, personId })
      : findDirectoryPeople({ ...scope, ...listing })
  )
}
