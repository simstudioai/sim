import type { MailchimpLandingPage } from '@/tools/mailchimp/types'
import { buildMailchimpUrl, MAILCHIMP_ERROR_EXTRACTOR } from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpUpdateLandingPageParams {
  apiKey: string
  pageId: string
  landingPageTitle?: string
  landingPageName?: string
  landingPageDescription?: string
  listId?: string
}

export interface MailchimpUpdateLandingPageResponse {
  success: boolean
  output: {
    landingPage: MailchimpLandingPage
    page_id: string
    success: boolean
  }
}

export const mailchimpUpdateLandingPageTool: ToolConfig<
  MailchimpUpdateLandingPageParams,
  MailchimpUpdateLandingPageResponse
> = {
  id: 'mailchimp_update_landing_page',
  name: 'Update Landing Page in Mailchimp',
  description: 'Update an existing landing page in Mailchimp',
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
    pageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The unique ID for the landing page (e.g., "abc123def4")',
    },
    landingPageTitle: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The title of the landing page (e.g., "Join Our Newsletter")',
    },
    landingPageName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Internal name of the landing page',
    },
    landingPageDescription: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Description of the landing page',
    },
    listId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of the audience that signups on the page join (e.g., "abc123def4")',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/landing-pages/${safeUrlPathSegment(params.pageId, 'pageId')}`
      ),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {}

      if (params.landingPageTitle) body.title = params.landingPageTitle
      if (params.landingPageName) body.name = params.landingPageName
      if (params.landingPageDescription) body.description = params.landingPageDescription
      if (params.listId) body.list_id = params.listId

      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        landingPage: data,
        page_id: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Updated landing page data',
      properties: {
        landingPage: { type: 'object', description: 'Updated landing page object' },
        page_id: { type: 'string', description: 'Landing page ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
