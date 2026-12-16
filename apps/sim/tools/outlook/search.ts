import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  CleanedOutlookMessage,
  OutlookMessagesResponse,
  OutlookSearchParams,
  OutlookSearchResponse,
} from '@/tools/outlook/types'
import { OUTLOOK_MESSAGE_OUTPUT_PROPERTIES } from '@/tools/outlook/types'
import { assertOutlookMessagesContinuation, cleanOutlookMessage } from '@/tools/outlook/utils'
import { getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Largest page this tool requests. Graph allows `$top` up to 1,000 and returns at most 1,000
 * `$search` results, but each message carries its full body, so larger result sets are read page by
 * page through `pageToken`.
 *
 * @see https://learn.microsoft.com/en-us/graph/search-query-parameter
 */
const MAX_SEARCH_PAGE_SIZE = 100

/**
 * Wraps a query as a Graph `$search` clause: the whole clause in double quotes, with embedded
 * backslashes and double quotes escaped, so phrases and KQL such as `from:alice "q3 report"`
 * survive intact.
 */
function toSearchClause(query: string): string {
  return `"${query.replace(/[\\"]/g, '\\$&')}"`
}

export const outlookSearchTool: ToolConfig<OutlookSearchParams, OutlookSearchResponse> = {
  id: 'outlook_search',
  name: 'Outlook Search',
  description: 'Search Outlook messages using a free-text query (Microsoft Graph $search)',
  version: '1.0.0',
  effect: 'read',
  assistant: { version: 1 },

  oauth: {
    required: true,
    provider: 'outlook',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Outlook',
    },
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Search text matched against the subject, body, sender, and recipients of messages',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Maximum number of messages per page (default: 10, max: ${MAX_SEARCH_PAGE_SIZE})`,
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'nextLink from a previous search to fetch the next page of results',
    },
  },

  request: {
    url: (params) => {
      if (params.pageToken) {
        return assertOutlookMessagesContinuation(params.pageToken, { search: true })
      }
      const query = params.query?.trim()
      if (!query) {
        throw new Error('A search query is required')
      }
      const maxResults = params.maxResults
        ? Math.max(
            1,
            Math.min(Math.floor(Math.abs(Number(params.maxResults))), MAX_SEARCH_PAGE_SIZE)
          )
        : 10
      const searchParams = new URLSearchParams({
        $search: toSearchClause(query),
        $top: String(maxResults),
      })
      return microsoftGraphUrl(`/v1.0/me/messages?${searchParams.toString()}`)
    },
    method: 'GET',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Access token is required')
      }
      return {
        Authorization: `Bearer ${params.accessToken}`,
      }
    },
  },

  transformResponse: async (response: Response) => {
    const data: OutlookMessagesResponse = await response.json()
    const messages = data.value || []
    const nextLink = getGraphNextPageUrl(data) ?? null

    if (messages.length === 0) {
      return {
        success: true,
        output: {
          message: 'No matching messages found.',
          results: [],
          nextLink,
        },
      }
    }

    const cleanedMessages: CleanedOutlookMessage[] = messages.map(cleanOutlookMessage)

    return {
      success: true,
      output: {
        message: `Found ${cleanedMessages.length} matching message(s).`,
        results: cleanedMessages,
        nextLink,
      },
    }
  },

  outputs: {
    message: { type: 'string', description: 'Success or status message' },
    results: {
      type: 'array',
      description: 'Array of matching email message objects',
      items: {
        type: 'object',
        properties: OUTLOOK_MESSAGE_OUTPUT_PROPERTIES,
      },
    },
    nextLink: {
      type: 'string',
      description: 'Pass as pageToken to fetch the next page; null on the last page',
      optional: true,
      nullable: true,
    },
  },
}
