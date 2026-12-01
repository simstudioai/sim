import type { ToolResponse } from '@/tools/types'

/** `organization_search` input: the Search MCP `search` arguments a block or agent may set. */
export interface OrganizationSearchParams {
  query?: string
  source?: string
  startDate?: string
  endDate?: string
  modifiedAfter?: string
  modifiedBefore?: string
  documentIds?: string[] | string
  sortBy?: string
  involving?: string
  nativeQueries?: unknown[]
  topK?: number
}

/** `organization_read_document` input: one document, or several read together. */
export interface OrganizationReadDocumentParams {
  documentId?: string
  documentIds?: string[] | string
  startChunkIndex?: number
  startOffset?: number
}

/** `organization_search_people` input: a directory query and per-field filters, or one personId. */
export interface OrganizationSearchPeopleParams {
  query?: string
  name?: string
  email?: string
  title?: string
  department?: string
  location?: string
  managerPersonId?: string
  personId?: string
  cursor?: string
}

/** `organization_list_my_chat_history` input: a window of the run's person's own questions. */
export interface OrganizationListMyChatHistoryParams {
  startDate?: string
  endDate?: string
  topK?: number
  cursor?: string
  sortBy?: 'newest' | 'oldest'
  includeAnswers?: boolean
}

/** `organization_list_my_activity` input: the window, one source, and the page to read. */
export interface OrganizationListMyActivityParams {
  startDate?: string
  endDate?: string
  source?: string
  topK?: number
  cursor?: string
}

/** `organization_search_experts` input: a topic, and filters on where and who. */
export interface OrganizationSearchExpertsParams {
  query: string
  source?: string | undefined
  startDate?: string | undefined
  endDate?: string | undefined
  department?: string | undefined
  location?: string | undefined
  topK?: number | undefined
}

/** Every Organization Search tool returns its Search MCP tool's result as its output. */
export interface OrganizationToolResponse extends ToolResponse {
  output: Record<string, unknown>
}
