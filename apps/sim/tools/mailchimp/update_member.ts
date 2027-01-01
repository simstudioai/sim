import {
  buildMailchimpUrl,
  buildMemberProfile,
  MAILCHIMP_ERROR_EXTRACTOR,
  type MailchimpMember,
  mailchimpMemberSegment,
  withSkipMergeValidation,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpUpdateMemberParams {
  apiKey: string
  listId: string
  subscriberEmail: string
  emailAddress?: string
  status?: string
  mergeFields?: string
  interests?: string
  language?: string
  vip?: boolean | string
  emailType?: string
  skipMergeValidation?: boolean | string
}

export interface MailchimpUpdateMemberResponse {
  success: boolean
  output: {
    member: MailchimpMember
    subscriber_hash: string
    success: boolean
  }
}

export const mailchimpUpdateMemberTool: ToolConfig<
  MailchimpUpdateMemberParams,
  MailchimpUpdateMemberResponse
> = {
  id: 'mailchimp_update_member',
  name: 'Update Member in Mailchimp Audience',
  description: 'Update an existing member in a Mailchimp audience',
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
    subscriberEmail: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Member email address or MD5 hash of the lowercase email',
    },
    emailAddress: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New member email address (e.g., "user@example.com")',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Subscriber status: "subscribed", "unsubscribed", "cleaned", "pending", or "transactional"',
    },
    mergeFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON object of merge fields (e.g., {"FNAME": "John", "LNAME": "Doe"})',
    },
    interests: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON object of interest IDs and their boolean values (e.g., {"abc123": true})',
    },
    language: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Subscriber language code (e.g., "en", "fr", "es_ES")',
    },
    vip: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Whether the member is a VIP',
    },
    emailType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email format the member asked for: "html" or "text"',
    },
    skipMergeValidation: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Accept the member even when required merge fields are missing',
    },
  },

  request: {
    url: (params) =>
      withSkipMergeValidation(
        buildMailchimpUrl(
          params.apiKey,
          `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members/${mailchimpMemberSegment(params.subscriberEmail)}`
        ),
        params.skipMergeValidation
      ),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = buildMemberProfile(params)
      if (params.emailAddress) body.email_address = params.emailAddress
      if (params.status) body.status = params.status
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()

    return {
      success: true,
      output: {
        member: data,
        subscriber_hash: data.id,
        success: true,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Updated member data',
      properties: {
        member: { type: 'object', description: 'Updated member object' },
        subscriber_hash: { type: 'string', description: 'Subscriber hash' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
