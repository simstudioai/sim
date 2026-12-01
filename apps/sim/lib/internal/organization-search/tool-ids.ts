/**
 * The Organization Search block's operations, one per Search MCP tool, each run by the tool
 * `organization_<id>`. This list is the only place an operation is named. Adding one:
 *
 * 1. Add `{ id, label }` here, with `id` the Search MCP tool name.
 * 2. Add its handler to `HANDLERS` in `lib/internal/organization-search/execute-tool.ts` (the type
 *    requires it), calling the same use case as the MCP tool.
 * 3. Admit `'executor'` in the organization `delegatedServices` of that use case's operation.
 * 4. Write its tool config in `tools/organization/<id>.ts`, export it from
 *    `tools/organization/index.ts`, and register it in `tools/registry.ts`.
 * 5. Give it fields, a canvas sentence, and outputs in `blocks/blocks/organization.ts`.
 * 6. Run `bun run generate`.
 */
export const ORGANIZATION_SEARCH_OPERATIONS = [
  { id: 'search', label: 'Search' },
  { id: 'read_document', label: 'Read Document' },
  { id: 'search_people', label: 'Search People' },
  { id: 'list_my_chat_history', label: 'List My Chat History' },
  { id: 'list_my_activity', label: 'List My Activity' },
  { id: 'search_experts', label: 'Search Experts' },
] as const

/** An operation of the block, named as the Search MCP tool it runs. */
export type OrganizationSearchOperationId = (typeof ORGANIZATION_SEARCH_OPERATIONS)[number]['id']
/** The internal tool that runs an operation. */
export type OrganizationSearchToolId = `organization_${OrganizationSearchOperationId}`

/** The tool an operation runs. */
export function organizationSearchToolId(
  operation: OrganizationSearchOperationId
): OrganizationSearchToolId {
  return `organization_${operation}`
}

/** Every operation's tool, for the block's tool access and the internal tool registry. */
export const ORGANIZATION_SEARCH_TOOL_IDS = ORGANIZATION_SEARCH_OPERATIONS.map(({ id }) =>
  organizationSearchToolId(id)
)
