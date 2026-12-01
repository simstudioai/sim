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
  return respondWithResultProvenance(call, listing.query, async () =>
    personId
      ? readDirectoryPerson({ ...scope, personId })
      : findDirectoryPeople({ ...scope, ...listing })
  )
}
