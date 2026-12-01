/**
 * The Organization Search block's tools: one per Search MCP tool, named `organization_<tool>`.
 * Adding a tool adds its id here (the type then requires its handler in `execute-tool.ts`), its
 * tool config under `tools/organization/`, and its operation in the block.
 */
export const ORGANIZATION_SEARCH_TOOL_IDS = [
  'organization_search',
  'organization_read_document',
  'organization_search_people',
  'organization_list_my_chat_history',
  'organization_list_my_activity',
] as const

export type OrganizationSearchToolId = (typeof ORGANIZATION_SEARCH_TOOL_IDS)[number]
