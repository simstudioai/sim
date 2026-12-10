import { ErrorExtractorId } from '@/tools/error-extractors'
import { clampGmailMaxResults, GMAIL_API_BASE, parseGmailIdList } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'

const GMAIL_HISTORY_TYPES = ['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved']

interface GmailListHistoryParams {
  accessToken: string
  startHistoryId: string
  historyTypes?: string | string[]
  labelId?: string
  maxResults?: number
  pageToken?: string
}

interface GmailListHistoryResponse {
  success: boolean
  output: {
    history: unknown[]
    historyId: string | null
    nextPageToken: string | null
  }
}

function parseHistoryTypes(value: unknown): string[] {
  const types = parseGmailIdList(value)
  for (const type of types) {
    if (!GMAIL_HISTORY_TYPES.includes(type)) {
      throw new Error(
        `Invalid history type "${type}". Use one or more of: ${GMAIL_HISTORY_TYPES.join(', ')}`
      )
    }
  }
  return types
}

export const gmailListHistoryV2Tool: ToolConfig<GmailListHistoryParams, GmailListHistoryResponse> =
  {
    id: 'gmail_list_history_v2',
    name: 'Gmail List History',
    description:
      'List changes to the mailbox (messages added or deleted, labels added or removed) since a history ID, for incremental sync',
    version: '2.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.GMAIL_HISTORY_ERRORS,

    oauth: {
      required: true,
      provider: 'google-email',
    },

    params: {
      accessToken: {
        type: 'string',
        required: true,
        visibility: 'hidden',
        description: 'Access token for Gmail API',
      },
      startHistoryId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description:
          'Return changes after this history ID (from Get Profile, Get Thread, or a previous List History). Expired IDs fail and need a full sync.',
      },
      historyTypes: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Comma-separated change types to return: messageAdded, messageDeleted, labelAdded, labelRemoved (default: all)',
      },
      labelId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Only return changes to messages carrying this label ID (e.g., INBOX)',
      },
      maxResults: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Maximum number of history records to return (default: 100, max: 500)',
      },
      pageToken: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Page token from a previous List History (nextPageToken)',
      },
    },

    request: {
      url: (params: GmailListHistoryParams) => {
        const startHistoryId = String(params.startHistoryId ?? '').trim()
        if (!startHistoryId) {
          throw new Error('startHistoryId is required')
        }
        const searchParams = new URLSearchParams()
        searchParams.append('startHistoryId', startHistoryId)
        for (const type of parseHistoryTypes(params.historyTypes)) {
          searchParams.append('historyTypes', type)
        }
        const labelId = String(params.labelId ?? '').trim()
        if (labelId) {
          searchParams.append('labelId', labelId)
        }
        const maxResults = clampGmailMaxResults(params.maxResults)
        if (maxResults) {
          searchParams.append('maxResults', maxResults.toString())
        }
        if (params.pageToken) {
          searchParams.append('pageToken', params.pageToken)
        }
        return `${GMAIL_API_BASE}/history?${searchParams.toString()}`
      },
      method: 'GET',
      headers: (params: GmailListHistoryParams) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
    },

    transformResponse: async (response: Response) => {
      const data = await response.json()
      return {
        success: true,
        output: {
          history: Array.isArray(data.history) ? data.history : [],
          historyId: data.historyId ?? null,
          nextPageToken: data.nextPageToken ?? null,
        },
      }
    },

    outputs: {
      history: {
        type: 'json',
        description:
          'History records [{id, messages, messagesAdded[{message}], messagesDeleted[{message}], labelsAdded[{message, labelIds}], labelsRemoved[{message, labelIds}]}]; each message has id and threadId',
      },
      historyId: {
        type: 'string',
        description: 'Current mailbox history ID; store it as the next startHistoryId',
        optional: true,
      },
      nextPageToken: {
        type: 'string',
        description: 'Token for fetching the next page of history',
        optional: true,
      },
    },
  }
