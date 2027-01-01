import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  mailchimpMemberSegment,
  withQuery,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const NOTE_PROPERTIES = {
  id: { type: 'number', description: 'Note ID' },
  note: { type: 'string', description: 'Note text', optional: true },
  created_at: {
    type: 'string',
    description: 'When the note was created (ISO 8601)',
    optional: true,
  },
  created_by: { type: 'string', description: 'Author of the note', optional: true },
  updated_at: {
    type: 'string',
    description: 'When the note was last updated (ISO 8601)',
    optional: true,
  },
  email_id: { type: 'string', description: 'MD5 hash of the member email address', optional: true },
  list_id: { type: 'string', description: 'Audience ID', optional: true },
} as const

export interface MailchimpGetMemberNotesParams {
  apiKey: string
  listId: string
  subscriberEmail: string
  sortField?: string
  sortDir?: string
  count?: string
  offset?: string
}

export interface MailchimpGetMemberNotesResponse {
  success: boolean
  output: {
    notes: Record<string, unknown>[]
    total_items: number
    total_returned: number
  }
}

export const mailchimpGetMemberNotesTool: ToolConfig<
  MailchimpGetMemberNotesParams,
  MailchimpGetMemberNotesResponse
> = {
  id: 'mailchimp_get_member_notes',
  name: 'Get Member Notes from Mailchimp',
  description: 'List the notes on a member of a Mailchimp audience',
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
    sortField: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by "created_at", "updated_at", or "note_id"',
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
          `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members/${mailchimpMemberSegment(params.subscriberEmail)}/notes`
        ),
        {
          sort_field: params.sortField,
          sort_dir: params.sortDir,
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
    const notes = data.notes ?? []
    return {
      success: true,
      output: {
        notes,
        total_items: data.total_items ?? notes.length,
        total_returned: notes.length,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Member notes',
      properties: {
        notes: {
          type: 'array',
          description: 'Notes on this page',
          items: { type: 'object', properties: NOTE_PROPERTIES },
        },
        total_items: { type: 'number', description: 'Total number of notes on the member' },
        total_returned: { type: 'number', description: 'Number of notes in this response' },
      },
    },
  },
}
