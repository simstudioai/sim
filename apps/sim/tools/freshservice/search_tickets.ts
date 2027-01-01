import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceSearchTicketsParams,
  FreshserviceTicketsSearchResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPageOf,
  freshserviceNumber,
  freshservicePage,
  freshserviceQuery,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceSearchTicketsTool: ToolConfig<
  FreshserviceSearchTicketsParams,
  FreshserviceTicketsSearchResponse
> = {
  id: 'freshservice_search_tickets',
  name: 'Freshservice Search Tickets',
  description: 'Find tickets with a filter query, 30 per page unless perPage says otherwise.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        "Filter query of at most 512 characters, such as priority:4 AND status:2 or created_at:>'2026-01-31'. Fields: status, priority, urgency, impact, agent_id, group_id, requester_id, email, tag, due_by, fr_due_by, created_at, updated_at, workspace_id, and custom fields",
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1',
    },
    perPage: FRESHSERVICE_PAGE_PARAMS.perPage,
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted, or 0 for every workspace',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/tickets/filter', {
        query: freshserviceQuery(params.query),
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        tickets: toArray(data.tickets).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_TICKET_PROPERTIES)
        ),
        total: typeof data.total === 'number' ? data.total : null,
        nextPage: freshserviceNextPageOf(data.total, params?.page, params?.perPage),
      },
    }
  },
  outputs: {
    tickets: {
      type: 'array',
      description: 'Tickets on this page',
      items: { type: 'object', properties: FRESHSERVICE_TICKET_PROPERTIES },
    },
    total: { type: 'number', description: 'Number of matches', nullable: true },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
