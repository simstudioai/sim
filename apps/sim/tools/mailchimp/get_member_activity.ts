import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  mailchimpMemberSegment,
  withQuery,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetMemberActivityParams {
  apiKey: string
  listId: string
  subscriberEmail: string
  activityFilters?: string
  count?: string
  offset?: string
}

export interface MailchimpGetMemberActivityResponse {
  success: boolean
  output: {
    activity: unknown[]
    email_id: string | null
    list_id: string | null
    total_returned: number
  }
}

export const mailchimpGetMemberActivityTool: ToolConfig<
  MailchimpGetMemberActivityParams,
  MailchimpGetMemberActivityResponse
> = {
  id: 'mailchimp_get_member_activity',
  name: 'Get Member Activity from Mailchimp',
  description:
    "Get a member's recent activity in an audience, such as opens, clicks, bounces, signups, and notes",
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
    activityFilters: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated activity types to return (e.g., "open,click,bounce")',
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
          `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members/${mailchimpMemberSegment(params.subscriberEmail)}/activity-feed`
        ),
        {
          activity_filters: params.activityFilters,
          count: params.count,
          offset: params.offset,
        }
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const activity = data.activity ?? []
    return {
      success: true,
      output: {
        activity,
        email_id: data.email_id ?? null,
        list_id: data.list_id ?? null,
        total_returned: activity.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Member activity',
      properties: {
        activity: {
          type: 'json',
          description:
            'Activity events, newest first; each has an activity_type and a type-specific shape (see Mailchimp activity schemas)',
        },
        email_id: {
          type: 'string',
          description: 'MD5 hash of the member email address',
          nullable: true,
        },
        list_id: { type: 'string', description: 'Audience ID', nullable: true },
        total_returned: { type: 'number', description: 'Number of events in this response' },
      },
    },
  },
}
