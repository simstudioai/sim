import { toRecord } from '@sim/utils/object'
import { FRESHDESK_TICKET_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskSearchParams, FreshdeskSearchTicketsResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  FRESHDESK_SEARCH_PAGE_PARAM,
  freshdeskQuery,
  freshdeskSearchNextPage,
  freshdeskSearchPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, NEXT_PAGE_OUTPUT } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskSearchTicketsTool: ToolConfig<
  FreshdeskSearchParams,
  FreshdeskSearchTicketsResponse
> = {
  id: 'freshdesk_search_tickets',
  name: 'Freshdesk Search Tickets',
  description:
    'Find tickets with a filter query on ticket fields and custom fields. Archived tickets are left out, and new changes take a few minutes to show.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        "Filter query of at most 512 characters, such as priority:4 AND status:2 or created_at:>'2026-01-31'. Fields: agent_id, group_id, priority, status, tag, type, due_by, fr_due_by, created_at, updated_at, closed_at, and custom fields by name",
    },
    ...FRESHDESK_SEARCH_PAGE_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/search/tickets', {
        query: freshdeskQuery(params.query),
        page: freshdeskSearchPage(params.page),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    const total = typeof data.total === 'number' ? data.total : null
    return {
      success: true,
      output: {
        tickets: mapFreshdeskList(data.results, FRESHDESK_TICKET_PROPERTIES),
        total,
        nextPage: freshdeskSearchNextPage(total, params?.page),
      },
    }
  },
  outputs: {
    tickets: {
      type: 'array',
      description: 'Matching tickets on this page',
      items: { type: 'object', properties: FRESHDESK_TICKET_PROPERTIES },
    },
    total: { type: 'number', description: 'Number of matching tickets', nullable: true },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
