import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_CSAT_RESPONSE_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCsatResponse,
  FreshserviceGetCsatResponseParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceGetCsatResponseTool: ToolConfig<
  FreshserviceGetCsatResponseParams,
  FreshserviceCsatResponse
> = {
  id: 'freshservice_get_csat_response',
  name: 'Freshservice Get CSAT Response',
  description: "Read the requester's satisfaction survey response on a ticket.",
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ticketId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Ticket ID, such as 12 or INC-12',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/csat_response`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        csatResponse: mapFreshservice(data.csat_response, FRESHSERVICE_CSAT_RESPONSE_PROPERTIES),
      },
    }
  },
  outputs: {
    csatResponse: {
      type: 'object',
      description: 'The survey response',
      properties: FRESHSERVICE_CSAT_RESPONSE_PROPERTIES,
    },
  },
}
