import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_SERVICE_ITEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceGetServiceItemParams,
  FreshserviceServiceItemResponse,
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

export const freshserviceGetServiceItemTool: ToolConfig<
  FreshserviceGetServiceItemParams,
  FreshserviceServiceItemResponse
> = {
  id: 'freshservice_get_service_item',
  name: 'Freshservice Get Service Item',
  description: 'Read a service catalog item and the fields its request form asks for.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    serviceItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Service item display ID, from List Service Items',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/service_catalog/items/${freshserviceId(params.serviceItemId, 'serviceItemId')}`
      ),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        serviceItem: mapFreshservice(data.service_item, FRESHSERVICE_SERVICE_ITEM_PROPERTIES),
      },
    }
  },
  outputs: {
    serviceItem: {
      type: 'object',
      description: 'The service item',
      properties: FRESHSERVICE_SERVICE_ITEM_PROPERTIES,
    },
  },
}
