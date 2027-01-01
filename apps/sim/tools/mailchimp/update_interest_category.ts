import type { MailchimpInterestCategory } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpUpdateInterestCategoryParams {
  apiKey: string
  listId: string
  interestCategoryId: string
  interestCategoryTitle?: string
  interestCategoryType?: string
  displayOrder?: number | string
}

export interface MailchimpUpdateInterestCategoryResponse {
  success: boolean
  output: {
    category: MailchimpInterestCategory
    interest_category_id: string
    success: boolean
  }
}

export const mailchimpUpdateInterestCategoryTool: ToolConfig<
  MailchimpUpdateInterestCategoryParams,
  MailchimpUpdateInterestCategoryResponse
> = {
  id: 'mailchimp_update_interest_category',
  name: 'Update Interest Category in Mailchimp Audience',
  description: 'Update an existing interest category in a Mailchimp audience',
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
    interestCategoryTitle: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The title of the interest category (e.g., "Email Preferences")',
    },
    interestCategoryType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'How the category is shown on the signup form: "checkboxes", "dropdown", "radio", or "hidden"',
    },
    displayOrder: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Position of the category on the signup form',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/lists/${safeUrlPathSegment(params.listId, 'listId')}/interest-categories/${safeUrlPathSegment(params.interestCategoryId, 'interestCategoryId')}`
      ),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}
      if (params.interestCategoryTitle) body.title = params.interestCategoryTitle
      if (params.interestCategoryType) body.type = params.interestCategoryType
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
        category: data,
        interest_category_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Updated interest category data',
      properties: {
        category: { type: 'object', description: 'Updated interest category object' },
        interest_category_id: { type: 'string', description: 'Interest category ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
