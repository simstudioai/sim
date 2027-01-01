import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR, withQuery } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpSearchTagsParams {
  apiKey: string
  listId: string
  tagName?: string
}

export interface MailchimpSearchTagsResponse {
  success: boolean
  output: {
    tags: Array<{ id: number; name: string }>
    total_items: number
  }
}

export const mailchimpSearchTagsTool: ToolConfig<
  MailchimpSearchTagsParams,
  MailchimpSearchTagsResponse
> = {
  id: 'mailchimp_search_tags',
  name: 'Search Tags in Mailchimp Audience',
  description: 'Find the tags in a Mailchimp audience, optionally by name',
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
    listId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the audience/list (e.g., "abc123def4")',
    },
    tagName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Tag name or the start of one to search for; leave empty to list tags',
    },
  },

  request: {
    url: (params) =>
      withQuery(
        buildMailchimpUrl(
          params.apiKey,
          `/lists/${safeUrlPathSegment(params.listId, 'listId')}/tag-search`
        ),
        { name: params.tagName }
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const tags = data.tags ?? []
    return {
      success: true,
      output: { tags, total_items: data.total_items ?? tags.length },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Matching tags',
      properties: {
        tags: {
          type: 'array',
          description: 'Matching tags',
          items: {
            type: 'object',
            properties: {
              id: { type: 'number', description: 'Tag ID' },
              name: { type: 'string', description: 'Tag name' },
            },
          },
        },
        total_items: { type: 'number', description: 'Total number of matching tags' },
      },
    },
  },
}
