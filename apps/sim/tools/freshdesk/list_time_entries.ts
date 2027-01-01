import { FRESHDESK_TIME_ENTRY_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskListTimeEntriesParams,
  FreshdeskTimeEntriesResponse,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_PAGE_PARAMS,
  FRESHDESK_READ,
  freshdeskBoolean,
  freshdeskId,
  freshdeskNextPage,
  freshdeskPage,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  freshworksWholeNumber,
  NEXT_PAGE_OUTPUT,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListTimeEntriesTool: ToolConfig<
  FreshdeskListTimeEntriesParams,
  FreshdeskTimeEntriesResponse
> = {
  id: 'freshdesk_list_time_entries',
  name: 'Freshdesk List Time Entries',
  description:
    'List time logged on one ticket, or across the helpdesk filtered by company, agent, date or billable. The filters apply only without a ticket ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ticketId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only time logged on this ticket',
    },
    companyId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only time logged for this company',
    },
    agentId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only time logged by this agent',
    },
    executedAfter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only work done after this time (ISO 8601)',
    },
    executedBefore: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only work done before this time (ISO 8601)',
    },
    billable: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only billable (true) or non-billable (false) time',
    },
    ...FRESHDESK_PAGE_PARAMS,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) => {
      const ticketId = String(params.ticketId ?? '').trim()
      if (ticketId) {
        return freshdeskUrl(
          params.domain,
          `/tickets/${freshdeskId(ticketId, 'ticketId')}/time_entries`,
          freshdeskPage(params)
        )
      }
      return freshdeskUrl(params.domain, '/time_entries', {
        company_id: freshworksWholeNumber(params.companyId, 'companyId'),
        agent_id: freshworksWholeNumber(params.agentId, 'agentId'),
        executed_after: params.executedAfter?.trim(),
        executed_before: params.executedBefore?.trim(),
        billable: freshdeskBoolean(params.billable, 'billable'),
        ...freshdeskPage(params),
      })
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      timeEntries: mapFreshdeskList(await response.json(), FRESHDESK_TIME_ENTRY_PROPERTIES),
      nextPage: freshdeskNextPage(response),
    },
  }),
  outputs: {
    timeEntries: {
      type: 'array',
      description: 'Time entries on this page',
      items: { type: 'object', properties: FRESHDESK_TIME_ENTRY_PROPERTIES },
    },
    nextPage: NEXT_PAGE_OUTPUT,
  },
}
