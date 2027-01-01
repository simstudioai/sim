import type { MailchimpInterestCategory } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpCreateInterestCategoryParams {
  apiKey: string
  listId: string
  interestCategoryTitle: string
  interestCategoryType: string
  displayOrder?: number | string
}

export interface MailchimpCreateInterestCategoryResponse {
  success: boolean
  output: {
    category: MailchimpInterestCategory
    interest_category_id: string
    success: boolean
  }
}

export const mailchimpCreateInterestCategoryTool: ToolConfig<
  MailchimpCreateInterestCategoryParams,
  MailchimpCreateInterestCategoryResponse
> = {
  id: 'mailchimp_create_interest_category',
  name: 'Create Interest Category in Mailchimp Audience',
  description: 'Create a new interest category in a Mailchimp audience',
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
    interestCategoryTitle: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The title of the interest category (e.g., "Email Preferences")',
    },
    interestCategoryType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The type of interest category: "checkboxes", "dropdown", "radio", or "hidden"',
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
        `/lists/${safeUrlPathSegment(params.listId, 'listId')}/interest-categories`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {
        title: params.interestCategoryTitle,
        type: params.interestCategoryType,
      }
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
      description: 'Created interest category data',
      properties: {
        category: { type: 'json', description: 'Created interest category object' },
        interest_category_id: { type: 'string', description: 'Created interest category ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
