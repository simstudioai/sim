import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTED_ITEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListRequestedItemsParams,
  FreshserviceRequestedItemsResponse,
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

export const freshserviceListRequestedItemsTool: ToolConfig<
  FreshserviceListRequestedItemsParams,
  FreshserviceRequestedItemsResponse
> = {
  id: 'freshservice_list_requested_items',
  name: 'Freshservice List Requested Items',
  description: 'List the items in a service request.',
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
      description: 'Service request ID, such as 12 or SR-12',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/requested_items`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        requestedItems: toArray(data.requested_items).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_REQUESTED_ITEM_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    requestedItems: {
      type: 'array',
      description: 'Requested items',
      items: { type: 'object', properties: FRESHSERVICE_REQUESTED_ITEM_PROPERTIES },
    },
  },
}
