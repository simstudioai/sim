import { GMAIL_API_BASE } from '@/tools/gmail/utils'
import type { ToolConfig } from '@/tools/types'

interface GmailListFiltersParams {
  accessToken: string
}

interface GmailFilter {
  id: string
  criteria: Record<string, unknown>
  action: Record<string, unknown>
}

interface GmailListFiltersResponse {
  success: boolean
  output: {
    filters: GmailFilter[]
  }
}

export const gmailListFiltersV2Tool: ToolConfig<GmailListFiltersParams, GmailListFiltersResponse> =
  {
    id: 'gmail_list_filters_v2',
    name: 'Gmail List Filters',
    description: 'List the message filters configured on the Gmail account',
    version: '2.0.0',
    effect: 'read',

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
    },

    request: {
      url: () => `${GMAIL_API_BASE}/settings/filters`,
      method: 'GET',
      headers: (params: GmailListFiltersParams) => ({
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      }),
    },

    transformResponse: async (response: Response) => {
      const data = await response.json()
      const filters: GmailFilter[] = (Array.isArray(data.filter) ? data.filter : []).map(
        (filter: Partial<GmailFilter>) => ({
          id: filter.id ?? '',
          criteria: filter.criteria ?? {},
          action: filter.action ?? {},
        })
      )
      return {
        success: true,
        output: { filters },
      }
    },

    outputs: {
      filters: {
        type: 'json',
        description:
          'Filters [{id, criteria: {from, to, subject, query, negatedQuery, hasAttachment, excludeChats, size, sizeComparison}, action: {addLabelIds, removeLabelIds, forward}}]',
      },
    },
  }
