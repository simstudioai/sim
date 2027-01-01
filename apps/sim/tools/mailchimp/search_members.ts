import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR, withQuery } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'

const MEMBER_PROPERTIES = {
  id: { type: 'string', description: 'MD5 hash of the lowercase email address' },
  email_address: { type: 'string', description: 'Email address', optional: true },
  status: { type: 'string', description: 'Subscription status', optional: true },
  list_id: { type: 'string', description: 'Audience ID', optional: true },
  merge_fields: {
    type: 'json',
    description: 'Merge field values keyed by merge tag',
    optional: true,
  },
  tags: { type: 'json', description: 'Up to 50 tags on the member ([{id, name}])', optional: true },
  last_changed: {
    type: 'string',
    description: 'When the member was last changed (ISO 8601)',
    optional: true,
  },
} as const

export interface MailchimpSearchMembersParams {
  apiKey: string
  query: string
  listId?: string
}

export interface MailchimpSearchMembersResponse {
  success: boolean
  output: {
    exact_matches: Record<string, unknown>[]
    exact_matches_total: number
    full_search: Record<string, unknown>[]
    full_search_total: number
  }
}

export const mailchimpSearchMembersTool: ToolConfig<
  MailchimpSearchMembersParams,
  MailchimpSearchMembersResponse
> = {
  id: 'mailchimp_search_members',
  name: 'Search Members in Mailchimp',
  description:
    'Search for members by email address or name across all audiences, or within one audience',
  version: '1.0.0',
  effect: 'read',
  oauth: MAILCHIMP_CREDENTIAL_OAUTH,
  errorExtractor: MAILCHIMP_ERROR_EXTRACTOR,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Mailchimp API key with server prefix',
    },
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'An email address or a first or last name (e.g., "jane@example.com")',
    },
    listId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only search this audience ID',
    },
  },

  request: {
    url: (params) =>
      withQuery(buildMailchimpUrl(params.apiKey, '/search-members'), {
        query: params.query,
        list_id: params.listId,
      }),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const exactMatches = data.exact_matches?.members ?? []
    const fullSearch = data.full_search?.members ?? []
    return {
      success: true,
      output: {
        exact_matches: exactMatches,
        exact_matches_total: data.exact_matches?.total_items ?? exactMatches.length,
        full_search: fullSearch,
        full_search_total: data.full_search?.total_items ?? fullSearch.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Search results',
      properties: {
        exact_matches: {
          type: 'array',
          description: 'Members whose email or name matches the query exactly',
          items: { type: 'object', properties: MEMBER_PROPERTIES },
        },
        exact_matches_total: { type: 'number', description: 'Total number of exact matches' },
        full_search: {
          type: 'array',
          description: 'Members that partly match the query',
          items: { type: 'object', properties: MEMBER_PROPERTIES },
        },
        full_search_total: { type: 'number', description: 'Total number of partial matches' },
      },
    },
  },
}
