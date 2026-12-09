import { toArray, toRecord } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  ATTACHMENT_OUTPUT_PROPERTIES,
  buildZendeskUrl,
  COMMENT_OUTPUT_PROPERTIES,
  cursorPageQuery,
  extractCursorPagingInfo,
  METADATA_OUTPUT,
  PAGING_OUTPUT,
  pickDeclared,
  readZendeskJson,
  ZENDESK_ACCOUNT_PARAMS,
  ZENDESK_CURSOR_PARAMS,
  type ZendeskAccountParams,
  type ZendeskListResponse,
  type ZendeskPaginationParams,
  zendeskJsonHeaders,
  zendeskListOutput,
} from '@/tools/zendesk/types'

interface ZendeskGetTicketCommentsParams extends ZendeskAccountParams, ZendeskPaginationParams {
  ticketId: string
  commentSort?: string
}

/** @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_comments/#list-comments */
export const zendeskGetTicketCommentsTool: ToolConfig<
  ZendeskGetTicketCommentsParams,
  ZendeskListResponse<'comments'>
> = {
  id: 'zendesk_get_ticket_comments',
  name: 'Get Ticket Comments from Zendesk',
  description: 'List the public replies and internal notes on a ticket',
  version: '1.0.0',
  effect: 'read',

  oauth: ZENDESK_CREDENTIAL_OAUTH,

  params: {
    ...ZENDESK_ACCOUNT_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID as a numeric string (e.g., "12345")',
    },
    commentSort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sort by creation time: "created_at" (oldest first, the default) or "-created_at" (newest first)',
    },
    ...ZENDESK_CURSOR_PARAMS,
  },

  request: {
    url: (params) => {
      const query = cursorPageQuery(params)
      if (params.commentSort) query.append('sort', params.commentSort)
      return `${buildZendeskUrl(params.subdomain, `/tickets/${safeUrlPathSegment(params.ticketId, 'ticketId')}/comments`)}?${query}`
    },
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_ticket_comments')
    const records = toArray(data.comments).map((comment) => ({
      ...pickDeclared(comment, COMMENT_OUTPUT_PROPERTIES),
      attachments: toArray(toRecord(comment).attachments).map((attachment) =>
        pickDeclared(attachment, ATTACHMENT_OUTPUT_PROPERTIES)
      ),
    }))
    return zendeskListOutput('comments', records, extractCursorPagingInfo(data))
  },

  outputs: {
    comments: {
      type: 'array',
      description: 'Comments on the ticket',
      items: { type: 'object', properties: COMMENT_OUTPUT_PROPERTIES },
    },
    paging: PAGING_OUTPUT,
    metadata: METADATA_OUTPUT,
  },
}
