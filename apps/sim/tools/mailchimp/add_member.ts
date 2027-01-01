import {
  buildMailchimpUrl,
  buildMemberProfile,
  buildMemberTagNames,
  MAILCHIMP_ERROR_EXTRACTOR,
  type MailchimpMember,
  withSkipMergeValidation,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpAddMemberParams {
  apiKey: string
  listId: string
  emailAddress: string
  status: string
  mergeFields?: string
  interests?: string
  tags?: string
  language?: string
  vip?: boolean | string
  emailType?: string
  skipMergeValidation?: boolean | string
}

export interface MailchimpAddMemberResponse {
  success: boolean
  output: {
    member: MailchimpMember
    subscriber_hash: string
    success: boolean
  }
}

export const mailchimpAddMemberTool: ToolConfig<
  MailchimpAddMemberParams,
  MailchimpAddMemberResponse
> = {
  id: 'mailchimp_add_member',
  name: 'Add Member to Mailchimp Audience',
  description: 'Add a new member to a Mailchimp audience',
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
    emailAddress: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Member email address (e.g., "user@example.com")',
    },
    status: {
      type: 'string',
      required: true,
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
    tags: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Tags to apply: a comma-separated list or JSON array of tag names (e.g., "VIP, Newsletter")',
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
          `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members`
        ),
        params.skipMergeValidation
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = {
        email_address: params.emailAddress,
        status: params.status,
        ...buildMemberProfile(params),
      }
      const tags = buildMemberTagNames(params.tags)
      if (tags) body.tags = tags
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
      description: 'Added member data',
      properties: {
        member: { type: 'json', description: 'Added member object' },
        subscriber_hash: { type: 'string', description: 'Subscriber hash ID' },
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
