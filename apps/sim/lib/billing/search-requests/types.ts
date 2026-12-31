import type { organizationSearchRequest } from '@sim/db/schema'

export type SearchRequestType =
  | 'search'
  | 'answer'
  | 'read_document'
  | 'search_people'
  | 'search_experts'
  | 'list_activity'
  | 'list_chat_history'
  | 'sim_link'

export type SearchRequestSurface = 'web' | 'desktop' | 'slack' | 'mcp' | 'api' | 'workflow'

type SearchRequestOutcome = (typeof organizationSearchRequest.$inferSelect)['outcome']

/** How a request ended. */
export type SearchRequestResult = Exclude<SearchRequestOutcome, 'pending'>

/** The request each Search tool makes, named as the Search MCP server and the workflow block do. */
export const SEARCH_TOOL_REQUEST_TYPES = {
  search: 'search',
  read_document: 'read_document',
  chat: 'answer',
  search_people: 'search_people',
  search_experts: 'search_experts',
  list_my_activity: 'list_activity',
  list_my_chat_history: 'list_chat_history',
} as const satisfies Record<string, SearchRequestType>

export const SEARCH_REQUEST_GROUPINGS = ['member', 'type', 'surface', 'outcome'] as const

export type SearchRequestGrouping = (typeof SEARCH_REQUEST_GROUPINGS)[number]
