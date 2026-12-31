import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_SERVICE_ITEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListServiceItemsParams,
  FreshserviceServiceItemsResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_PAGE_PARAMS,
  FRESHSERVICE_READ,
  freshserviceNextPage,
  freshserviceNumber,
  freshservicePage,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListServiceItemsTool: ToolConfig<
  FreshserviceListServiceItemsParams,
  FreshserviceServiceItemsResponse
> = {
  id: 'freshservice_list_service_items',
  name: 'Freshservice List Service Items',
  description: 'List the items in the service catalog.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    categoryId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only items in this category',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted',
    },
    page: FRESHSERVICE_PAGE_PARAMS.page,
    perPage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Results per page, from 1 to 30 (default 30)',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/service_catalog/items', {
        category_id: freshserviceNumber(params.categoryId, 'categoryId'),
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        ...freshservicePage(params, 30),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        serviceItems: toArray(data.service_items).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_SERVICE_ITEM_PROPERTIES)
        ),
        nextPage: freshserviceNextPage(response),
      },
    }
  },
  outputs: {
    serviceItems: {
      type: 'array',
      description: 'Service items on this page',
      items: { type: 'object', properties: FRESHSERVICE_SERVICE_ITEM_PROPERTIES },
    },
    nextPage: {
      type: 'number',
      description: 'Page to ask for next, or null on the last page',
      nullable: true,
    },
  },
}
