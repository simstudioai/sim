import type { MailchimpInterest } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpUpdateInterestParams {
  apiKey: string
  listId: string
  interestCategoryId: string
  interestId: string
  interestName?: string
  displayOrder?: number | string
}

export interface MailchimpUpdateInterestResponse {
  success: boolean
  output: {
    interest: MailchimpInterest
    interest_id: string
    success: boolean
  }
}

export const mailchimpUpdateInterestTool: ToolConfig<
  MailchimpUpdateInterestParams,
  MailchimpUpdateInterestResponse
> = {
  id: 'mailchimp_update_interest',
  name: 'Update Interest in Mailchimp Interest Category',
  description: 'Update an existing interest in an interest category in a Mailchimp audience',
  version: '1.0.0',
  effect: 'write',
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
    interestCategoryId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the interest category (e.g., "xyz789")',
    },
    interestId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the interest (e.g., "def456")',
    },
    interestName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The name of the interest (e.g., "Weekly Updates")',
    },
    displayOrder: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Position of the interest on the signup form',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/lists/${safeUrlPathSegment(params.listId, 'listId')}/interest-categories/${safeUrlPathSegment(params.interestCategoryId, 'interestCategoryId')}/interests/${safeUrlPathSegment(params.interestId, 'interestId')}`
      ),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}
      if (params.interestName) body.name = params.interestName
      const displayOrder = parseIntegerParam(params.displayOrder, 'Display order')
      if (displayOrder !== undefined) body.display_order = displayOrder
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        interest: data,
        interest_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Updated interest data',
      properties: {
        interest: { type: 'object', description: 'Updated interest object' },
        interest_id: { type: 'string', description: 'Interest ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
