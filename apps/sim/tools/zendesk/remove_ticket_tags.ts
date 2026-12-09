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

interface ZendeskRemoveTicketTagsParams extends ZendeskAccountParams {
  ticketId: string
  ticketTags: string
}

interface ZendeskRemoveTicketTagsResponse {
  success: boolean
  output: { tags: string[]; success: boolean }
}

/** @see https://developer.zendesk.com/api-reference/ticketing/ticket-management/tags/#remove-tags */
export const zendeskRemoveTicketTagsTool: ToolConfig<
  ZendeskRemoveTicketTagsParams,
  ZendeskRemoveTicketTagsResponse
> = {
  id: 'zendesk_remove_ticket_tags',
  name: 'Remove Ticket Tags in Zendesk',
  description: 'Remove tags from a ticket and keep the rest. Does not work on closed tickets',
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
      description: 'Comma-separated tags to remove (e.g., "billing, urgent")',
    },
  },

  request: {
    url: (params) => {
      const tags = splitZendeskList(params.ticketTags)
      if (tags.length === 0) throw new Error('ticketTags must name at least one tag')
      const path = `/tickets/${safeUrlPathSegment(params.ticketId, 'ticketId')}/tags`
      return `${buildZendeskUrl(params.subdomain, path)}?${new URLSearchParams({ tags: tags.join(',') })}`
    },
    method: 'DELETE',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'remove_ticket_tags')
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
