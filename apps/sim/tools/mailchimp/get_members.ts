import { toBooleanFromInput } from '@sim/utils/coerce'
import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  type MailchimpMember,
  withQuery,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpGetMembersParams {
  apiKey: string
  listId: string
  status?: string
  sinceLastChanged?: string
  beforeLastChanged?: string
  sinceTimestampOpt?: string
  vipOnly?: boolean | string
  sortField?: string
  sortDir?: string
  count?: string
  offset?: string
}

export interface MailchimpGetMembersResponse {
  success: boolean
  output: {
    members: MailchimpMember[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetMembersTool: ToolConfig<
  MailchimpGetMembersParams,
  MailchimpGetMembersResponse
> = {
  id: 'mailchimp_get_members',
  name: 'Get Members from Mailchimp Audience',
  description: 'Retrieve a list of members from a Mailchimp audience',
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
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Filter by status: "subscribed", "unsubscribed", "cleaned", "pending", "transactional", or "archived"',
    },
    sinceLastChanged: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only members whose info changed after this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
    },
    beforeLastChanged: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only members whose info changed before this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
    },
    sinceTimestampOpt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only members who opted in after this time, ISO 8601 date-time (e.g., "2024-01-01T00:00:00Z")',
    },
    vipOnly: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only return VIP members',
    },
    sortField: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by "timestamp_opt", "timestamp_signup", or "last_changed"',
    },
    sortDir: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort direction: "ASC" or "DESC"',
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
          `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members`
        ),
        {
          status: params.status,
          since_last_changed: params.sinceLastChanged,
          before_last_changed: params.beforeLastChanged,
          since_timestamp_opt: params.sinceTimestampOpt,
          vip_only: toBooleanFromInput(params.vipOnly) ? 'true' : undefined,
          sort_field: params.sortField,
          sort_dir: params.sortDir,
          count: params.count,
          offset: params.offset,
        }
      ),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const members = data.members || []

    return {
      success: true,
      output: {
        members,
        total_items: data.total_items || members.length,
        total_returned: members.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the members were successfully retrieved' },
    output: {
      type: 'object',
      description: 'Members data',
      properties: {
        members: { type: 'json', description: 'Array of member objects' },
        total_items: { type: 'number', description: 'Total number of members' },
        total_returned: {
          type: 'number',
          description: 'Number of members returned in this response',
        },
      },
    },
  },
}
