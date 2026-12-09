import { ZENDESK_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'
import {
  buildZendeskUrl,
  pickDeclared,
  readZendeskJson,
  TICKET_METRIC_OUTPUT_PROPERTIES,
  ZENDESK_ACCOUNT_PARAMS,
  type ZendeskAccountParams,
  zendeskJsonHeaders,
} from '@/tools/zendesk/types'

interface ZendeskGetTicketMetricsParams extends ZendeskAccountParams {
  ticketId: string
}

interface ZendeskGetTicketMetricsResponse {
  success: boolean
  output: { ticket_metric: Record<string, unknown>; success: boolean }
}

/** @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_metrics/#show-ticket-metrics */
export const zendeskGetTicketMetricsTool: ToolConfig<
  ZendeskGetTicketMetricsParams,
  ZendeskGetTicketMetricsResponse
> = {
  id: 'zendesk_get_ticket_metrics',
  name: 'Get Ticket Metrics from Zendesk',
  description: 'Get the reply, wait, and resolution times of a ticket',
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
  },

  request: {
    url: (params) =>
      buildZendeskUrl(
        params.subdomain,
        `/tickets/${safeUrlPathSegment(params.ticketId, 'ticketId')}/metrics`
      ),
    method: 'GET',
    headers: zendeskJsonHeaders,
  },

  transformResponse: async (response: Response) => {
    const data = await readZendeskJson(response, 'get_ticket_metrics')
    return {
      success: true,
      output: {
        ticket_metric: pickDeclared(data.ticket_metric, TICKET_METRIC_OUTPUT_PROPERTIES),
        success: true,
      },
    }
  },

  outputs: {
    ticket_metric: {
      type: 'object',
      description: 'Ticket metrics',
      properties: TICKET_METRIC_OUTPUT_PROPERTIES,
    },
  },
}
