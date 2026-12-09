import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import {
  appendCursorPaginationParams,
  buildZendeskUrl,
  extractCursorPagingInfo,
  handleZendeskError,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  ZENDESK_CREDENTIAL_PARAMS,
  zendeskAuthorization,
} from '@/tools/zendesk/types'

export interface ZendeskSearchParams {
  email: string
  apiToken: string
  subdomain: string
  query: string
  filterType: string
  perPage?: string
  pageAfter?: string
}

export interface ZendeskSearchResponse {
  success: boolean
  output: {
    results: any[]
    paging?: {
      after_cursor: string | null
      has_more: boolean
    }
    metadata: {
      total_returned: number
      has_more: boolean
    }
    success: boolean
  }
}

/**
 * The export endpoint takes the object type only from `filter[type]` and rejects a query that
 * also names one, so a `type:` or `-type:` keyword is removed (`ticket_type:` and other keywords are kept).
 * @see https://developer.zendesk.com/api-reference/ticketing/ticket-management/search/#export-search-results
 */
function withoutTypeKeyword(query: string): string {
  const terms: string[] = []
  let term = ''
  let inQuotes = false
  for (const char of query) {
    if (char === '"') inQuotes = !inQuotes
    if (!inQuotes && /\s/.test(char)) {
      if (term) terms.push(term)
      term = ''
      continue
    }
    term += char
  }
  if (term) terms.push(term)
  return terms.filter((t) => !/^-?type:/i.test(t)).join(' ')
}

export const zendeskSearchTool: ToolConfig<ZendeskSearchParams, ZendeskSearchResponse> = {
  id: 'zendesk_search',
  name: 'Search Zendesk',
  description: 'Unified search across tickets, users, and organizations in Zendesk',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_CREDENTIAL_PARAMS,
    email: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Zendesk email address',
    },
    apiToken: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Zendesk API token',
    },
    subdomain: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Your Zendesk subdomain',
    },
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Search query string using Zendesk search syntax (e.g., "status:open priority:urgent"). The resource type comes from filterType; a "type:" keyword in the query is dropped',
    },
    filterType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Resource type to search for: "ticket", "user", "organization", or "group"',
    },
    perPage: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page as a number string (max: "1000"; Zendesk recommends "100")',
    },
    pageAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor from a previous response to fetch the next page of results',
    },
  },

  request: {
    url: (params) => {
      const queryParams = new URLSearchParams()
      queryParams.append('query', withoutTypeKeyword(params.query))
      queryParams.append('filter[type]', params.filterType)
      appendCursorPaginationParams(queryParams, params)

      const query = queryParams.toString()
      const url = buildZendeskUrl(params.subdomain, '/search/export')
      return `${url}?${query}`
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: zendeskAuthorization(params),
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    if (!response.ok) {
      const data = await response.json()
      handleZendeskError(data, response.status, 'search')
    }

    const data = await response.json()
    const results = data.results || []
    const paging = extractCursorPagingInfo(data)

    return {
      success: true,
      output: {
        results,
        paging,
        metadata: {
          total_returned: results.length,
          has_more: paging.has_more,
        },
        success: true,
      },
    }
  },

  outputs: {
    results: {
      type: 'array',
      description:
        'Array of result objects (tickets, users, or organizations depending on search query)',
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
