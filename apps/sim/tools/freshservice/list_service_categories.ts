import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_SERVICE_CATEGORY_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceListServiceCategoriesParams,
  FreshserviceServiceCategoriesResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceNumber,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceListServiceCategoriesTool: ToolConfig<
  FreshserviceListServiceCategoriesParams,
  FreshserviceServiceCategoriesResponse
> = {
  id: 'freshservice_list_service_categories',
  name: 'Freshservice List Service Categories',
  description: 'List the categories in the service catalog.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/service_catalog/categories', {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        serviceCategories: toArray(data.service_categories).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_SERVICE_CATEGORY_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    serviceCategories: {
      type: 'array',
      description: 'Service categories',
      items: { type: 'object', properties: FRESHSERVICE_SERVICE_CATEGORY_PROPERTIES },
    },
  },
}
