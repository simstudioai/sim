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
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceId,
  freshserviceNextPage,
  freshservicePage,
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
    ...FRESHSERVICE_PAGE_PARAMS,
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/requested_items`,
        freshservicePage(params)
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
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    requestedItems: {
      type: 'array',
      description: 'Requested items on this page, newest first',
      items: { type: 'object', properties: FRESHSERVICE_REQUESTED_ITEM_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
