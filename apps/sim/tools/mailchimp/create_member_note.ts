import {
  buildMailchimpUrl,
  MAILCHIMP_ERROR_EXTRACTOR,
  mailchimpMemberSegment,
} from '@/tools/mailchimp/types'
import { MAILCHIMP_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export interface MailchimpCreateMemberNoteParams {
  apiKey: string
  listId: string
  subscriberEmail: string
  note: string
}

export interface MailchimpCreateMemberNoteResponse {
  success: boolean
  output: {
    note_id: number | null
    note: string | null
    created_at: string | null
    created_by: string | null
    email_id: string | null
    list_id: string | null
  }
}

export const mailchimpCreateMemberNoteTool: ToolConfig<
  MailchimpCreateMemberNoteParams,
  MailchimpCreateMemberNoteResponse
> = {
  id: 'mailchimp_create_member_note',
  name: 'Add Note to Mailchimp Member',
  description: 'Add a note to a member of a Mailchimp audience',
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
    note: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Note text, up to 1,000 characters (e.g., "Asked for a demo on the pricing page")',
    },
  },

  request: {
    url: (params) =>
      buildMailchimpUrl(
        params.apiKey,
        `/lists/${safeUrlPathSegment(params.listId, 'listId')}/members/${mailchimpMemberSegment(params.subscriberEmail)}/notes`
      ),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({ note: params.note }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        note_id: data.id ?? null,
        note: data.note ?? null,
        created_at: data.created_at ?? null,
        created_by: data.created_by ?? null,
        email_id: data.email_id ?? null,
        list_id: data.list_id ?? null,
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Operation success status' },
    output: {
      type: 'object',
      description: 'Created note',
      properties: {
        note_id: { type: 'number', description: 'Note ID', nullable: true },
        note: { type: 'string', description: 'Note text', nullable: true },
        created_at: {
          type: 'string',
          description: 'When the note was created (ISO 8601)',
          nullable: true,
        },
        created_by: { type: 'string', description: 'Author of the note', nullable: true },
        email_id: {
          type: 'string',
          description: 'MD5 hash of the member email address',
          nullable: true,
        },
        list_id: { type: 'string', description: 'Audience ID', nullable: true },
      },
    },
  },
}
