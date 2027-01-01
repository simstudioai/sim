import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListTicketsParams,
  FreshserviceTicketsResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceList,
  freshserviceNextPage,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListTicketsTool: ToolConfig<
  FreshserviceListTicketsParams,
  FreshserviceTicketsResponse
> = {
  id: 'freshservice_list_tickets',
  name: 'Freshservice List Tickets',
  description:
    'List tickets, newest first. Only tickets created in the past 30 days are returned unless updatedSince is set.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Ready-made filter: new_and_my_open, watching, spam, deleted or archived',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tickets raised by this email address',
    },
    requesterId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tickets raised by this user ID',
    },
    updatedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only tickets updated since this time (ISO 8601); needed to reach tickets older than 30 days',
    },
    ticketType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only Incident or Service Request',
    },
    orderType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort order: asc or desc (default)',
    },
    include: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Extra details to include, comma-separated: requester, requested_for, stats, department, tags, created_by, onboarding_context, offboarding_context, skill, skillset. Each one costs extra API calls',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted, or 0 for every workspace',
    },
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/tickets', {
        filter: params.filter,
        email: params.email?.trim(),
        requester_id: freshserviceNumber(params.requesterId, 'requesterId'),
        updated_since: params.updatedSince?.trim(),
        type: params.ticketType,
        order_type: params.orderType,
        include: freshserviceList(params.include, 'include')?.join(','),
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        tickets: toArray(data.tickets).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_TICKET_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    tickets: {
      type: 'array',
      description: 'Tickets on this page',
      items: { type: 'object', properties: FRESHSERVICE_TICKET_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
