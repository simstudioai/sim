import { toArray } from '@sim/utils/object'
import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  readZendeskJson,
  splitZendeskList,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  zendeskJsonHeaders,
} from '@/tools/zendesk/types'

interface ZendeskAddTicketTagsParams extends ZendeskAccountParams {
  ticketId: string
  ticketTags: string
}

interface ZendeskAddTicketTagsResponse {
  success: boolean
  output: { tags: string[]; success: boolean }
}

/** @see https://developer.zendesk.com/api-reference/ticketing/ticket-management/tags/#add-tags */
export const zendeskAddTicketTagsTool: ToolConfig<
  ZendeskAddTicketTagsParams,
  ZendeskAddTicketTagsResponse
> = {
  id: 'zendesk_add_ticket_tags',
  name: 'Add Ticket Tags in Zendesk',
  description: 'Add tags to a ticket and keep its existing tags. Does not work on closed tickets',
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
    ticketTags: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated tags to add (e.g., "billing, urgent")',
    },
  },

  request: {
    url: (params) =>
      buildZendeskUrl(
        params.subdomain,
        `/tickets/${safeUrlPathSegment(params.ticketId, 'ticketId')}/tags`
      ),
    method: 'PUT',
    headers: zendeskJsonHeaders,
    body: (params) => {
      const tags = splitZendeskList(params.ticketTags)
      if (tags.length === 0) throw new Error('ticketTags must name at least one tag')
      return { tags }
    },
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'add_ticket_tags')
    const tags = toArray<string>(data.tags)
    return { success: true, output: { tags, success: true } }
  },

  outputs: {
    tags: {
      type: 'array',
      description: 'Tags on the ticket after the change',
      items: { type: 'string', description: 'Tag name' },
    },
  },
}
