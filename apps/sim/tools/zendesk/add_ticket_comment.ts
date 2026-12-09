import { toRecord } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  readZendeskJson,
  TICKET_OUTPUT_PROPERTIES,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  zendeskJsonHeaders,
} from '@/tools/zendesk/types'

/**
 * Always decided here: without `public`, Zendesk reuses the visibility the ticket was created
 * with, which could send a note meant for agents to the customer.
 */
function isPublicComment(visibility: string | undefined): boolean {
  if (!visibility || visibility === 'internal') return false
  if (visibility === 'public') return true
  throw new Error('commentVisibility must be "internal" or "public"')
}

interface ZendeskAddTicketCommentParams extends ZendeskAccountParams {
  ticketId: string
  commentBody: string
  commentVisibility?: string
}

interface ZendeskAddTicketCommentResponse {
  success: boolean
  output: {
    ticket: Record<string, unknown>
    ticket_id: number | null
    audit_id: number | null
    success: boolean
  }
}

/** @see https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/#update-ticket */
export const zendeskAddTicketCommentTool: ToolConfig<
  ZendeskAddTicketCommentParams,
  ZendeskAddTicketCommentResponse
> = {
  id: 'zendesk_add_ticket_comment',
  name: 'Add Ticket Comment in Zendesk',
  description:
    'Add an internal note or a public reply to a ticket. Internal unless public is chosen',
  version: '1.0.0',
  effect: 'write',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID as a numeric string (e.g., "12345")',
    },
    commentBody: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment text',
    },
    commentVisibility: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        '"internal" (default) for a note only agents see, or "public" for a reply the requester can see and may be emailed',
    },
  },

  request: {
    url: (params) =>
      buildZendeskUrl(
        params.subdomain,
        `/tickets/${safeUrlPathSegment(params.ticketId, 'ticketId')}`
      ),
    method: 'PUT',
    headers: zendeskJsonHeaders,
    body: (params) => {
      const body = params.commentBody
      if (typeof body !== 'string' || !body.trim()) {
        throw new Error('commentBody must be non-empty text')
      }
      return {
        ticket: {
          comment: { body, public: isPublicComment(params.commentVisibility) },
        },
      }
    },
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response)
    const ticket = toRecord(data.ticket)
    const audit = toRecord(data.audit)
    return {
      success: true,
      output: {
        ticket,
        ticket_id: typeof ticket.id === 'number' ? ticket.id : null,
        audit_id: typeof audit.id === 'number' ? audit.id : null,
        success: true,
      },
    }
  },

  outputs: {
    ticket: {
      type: 'object',
      description: 'Updated ticket object',
      properties: TICKET_OUTPUT_PROPERTIES,
    },
    ticket_id: { type: 'number', description: 'The ticket ID', optional: true },
    audit_id: {
      type: 'number',
      description: 'ID of the audit that recorded the comment',
      optional: true,
    },
  },
}
