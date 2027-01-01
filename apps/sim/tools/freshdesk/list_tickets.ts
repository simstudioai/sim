import { FRESHDESK_TICKET_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskListTicketsParams, FreshdeskTicketsResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksList,
  freshworksWholeNumber,
  NEXT_PAGE_OUTPUT,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListTicketsTool: ToolConfig<
  FreshdeskListTicketsParams,
  FreshdeskTicketsResponse
> = {
  id: 'freshdesk_list_tickets',
  name: 'Freshdesk List Tickets',
  description:
    'List tickets, newest first. Only tickets created in the past 30 days are returned unless updatedSince is set, and at most 300 pages.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Ready-made filter: new_and_my_open, watching, spam or deleted',
    },
    requesterId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tickets raised by this contact ID',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tickets raised by this email address',
    },
    uniqueExternalId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tickets raised by the contact with this external ID',
    },
    companyId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only tickets of this company',
    },
    updatedSince: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only tickets updated since this time (ISO 8601); needed to reach tickets older than 30 days',
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sort by created_at (default), due_by, updated_at or status',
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
        'Extra details to include, comma-separated: description, requester, stats. Each costs two extra API credits',
    },
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/tickets', {
        filter: params.filter?.trim(),
        requester_id: freshworksWholeNumber(params.requesterId, 'requesterId'),
        email: params.email?.trim(),
        unique_external_id: params.uniqueExternalId?.trim(),
        company_id: freshworksWholeNumber(params.companyId, 'companyId'),
        updated_since: params.updatedSince?.trim(),
        order_by: params.orderBy?.trim(),
        order_type: params.orderType?.trim(),
        include: freshworksList(params.include, 'include')?.join(','),
        ...freshdeskPage(params),
      }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      tickets: mapFreshdeskList(await response.json(), FRESHDESK_TICKET_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    tickets: {
      type: 'array',
      description: 'Tickets on this page',
      items: { type: 'object', properties: FRESHDESK_TICKET_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
