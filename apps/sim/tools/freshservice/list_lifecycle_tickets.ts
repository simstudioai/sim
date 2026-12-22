import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_LIFECYCLE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceLifecycleTicketsResponse,
  FreshserviceListLifecycleTicketsParams,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceLifecycleKind,
  freshserviceLifecyclePath,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListLifecycleTicketsTool: ToolConfig<
  FreshserviceListLifecycleTicketsParams,
  FreshserviceLifecycleTicketsResponse
> = {
  id: 'freshservice_list_lifecycle_tickets',
  name: 'Freshservice List Lifecycle Tickets',
  description: 'List the tickets of an onboarding or offboarding request.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    requestType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'onboarding (default) or offboarding',
    },
    requestId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Request ID',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `${freshserviceLifecyclePath(params.requestType)}/${freshserviceId(params.requestId, 'requestId')}/tickets`
      ),
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        tickets: toArray(data[`${freshserviceLifecycleKind(params?.requestType)}_tickets`]).map(
          (entry) => mapFreshservice(entry, FRESHSERVICE_LIFECYCLE_TICKET_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    tickets: {
      type: 'array',
      description: 'Tickets of the request',
      items: { type: 'object', properties: FRESHSERVICE_LIFECYCLE_TICKET_PROPERTIES },
    },
  },
}
