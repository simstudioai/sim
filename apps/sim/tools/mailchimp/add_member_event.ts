import { toBooleanFromInput } from '@sim/utils/coerce'
import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  mailchimpMemberSegment,
} from '@/tools/mailchimp/types'
import { parseJsonObjectParam } from '@/tools/shared/json-param'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpAddMemberEventParams {
  apiKey: string
  listId: string
  subscriberEmail: string
  eventName: string
  eventProperties?: string
  occurredAt?: string
  isSyncing?: boolean | string
}

export interface MailchimpAddMemberEventResponse {
  success: boolean
  output: {
    success: boolean
  }
}

export const mailchimpAddMemberEventTool: ToolConfig<
  MailchimpAddMemberEventParams,
  MailchimpAddMemberEventResponse
> = {
  id: 'mailchimp_add_member_event',
  name: 'Add Event to Mailchimp Member',
  description:
    'Add a custom event to a member of a Mailchimp audience; events can trigger automations unless marked as syncing',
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
    eventName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Event name, 2-30 characters (e.g., "purchased")',
    },
    eventProperties: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON object of string properties for the event (e.g., {"plan": "pro"})',
    },
    occurredAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'When the event happened, ISO 8601 (e.g., "2024-01-01T12:00:00Z"); defaults to now',
    },
    isSyncing: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Record the event without triggering automations',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members/${mailchimpMemberSegment(params.subscriberEmail)}/events`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = { name: params.eventName }
      const properties = parseJsonObjectParam(params.eventProperties, 'Event properties')
      if (properties) {
        const values = Object.entries(properties)
        if (values.some(([, value]) => typeof value !== 'string')) {
          throw new Error('Event properties must all be text values (e.g., {"seats": "5"})')
        }
        body.properties = properties
      }
      if (params.occurredAt) body.occurred_at = params.occurredAt
      const isSyncing = toBooleanFromInput(params.isSyncing)
      if (isSyncing !== undefined) body.is_syncing = isSyncing
      return body
    },
  },

  transformResponse: async () => ({ success: true, output: { success: true } }),

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Event confirmation',
      properties: {
        success: { type: 'boolean', description: 'Operation success' },
      },
    },
  },
}
