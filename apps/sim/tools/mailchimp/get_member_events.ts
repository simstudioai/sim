import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  mailchimpMemberSegment,
  withQuery,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const EVENT_PROPERTIES = {
  name: { type: 'string', description: 'Event name', optional: true },
  occurred_at: {
    type: 'string',
    description: 'When the event happened (ISO 8601)',
    optional: true,
  },
  properties: { type: 'json', description: 'Event properties', optional: true },
} as const

export interface MailchimpGetMemberEventsParams {
  apiKey: string
  listId: string
  subscriberEmail: string
  count?: string
  offset?: string
}

export interface MailchimpGetMemberEventsResponse {
  success: boolean
  output: {
    events: Record<string, unknown>[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetMemberEventsTool: ToolConfig<
  MailchimpGetMemberEventsParams,
  MailchimpGetMemberEventsResponse
> = {
  id: 'mailchimp_get_member_events',
  name: 'Get Member Events from Mailchimp',
  description: 'List the custom events recorded on a member of a Mailchimp audience',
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
    subscriberEmail: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Member email address or MD5 hash of the lowercase email',
    },
    count: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to return (default: 10, max: 1000)',
    },
    offset: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to skip for pagination',
    },
  },

  request: {
    url: (params) =>
      withQuery(
        buildMailchimpUrl(
          params.apiKey,
          `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members/${mailchimpMemberSegment(params.subscriberEmail)}/events`
        ),
        { count: params.count, offset: params.offset }
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const events = data.events ?? []
    return {
      success: true,
      output: {
        events,
        total_items: data.total_items ?? events.length,
        total_returned: events.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Member events',
      properties: {
        events: {
          type: 'array',
          description: 'Events on this page',
          items: { type: 'object', properties: EVENT_PROPERTIES },
        },
        total_items: { type: 'number', description: 'Total number of events on the member' },
        total_returned: { type: 'number', description: 'Number of events in this response' },
      },
    },
  },
}
