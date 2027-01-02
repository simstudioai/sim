import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTED_ITEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceAddRequestedItemParams,
  FreshserviceRequestedItemResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceBody,
  freshserviceId,
  freshserviceNumber,
  freshserviceObject,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import { freshworksNumericId } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshserviceAddRequestedItemTool: ToolConfig<
  FreshserviceAddRequestedItemParams,
  FreshserviceRequestedItemResponse
> = {
  id: 'freshservice_add_requested_item',
  name: 'Freshservice Add Requested Item',
  description: 'Add a catalog item to a service request.',
  version: '1.0.0',
  effect: 'write',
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
    serviceItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Service item display ID, from List Service Items',
    },
    customFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Request form values by field name',
    },
    quantity: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many (default 1); accepted only when the item allows a quantity',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/requested_items`
      ),
    method: 'POST',
    body: (params) => {
      const quantity = freshserviceNumber(params.quantity, 'quantity')
      if (quantity !== undefined && quantity < 1) throw new Error('quantity must be 1 or more')
      return freshserviceBody({
        item_id: freshworksNumericId(
          freshserviceId(params.serviceItemId, 'serviceItemId'),
          'serviceItemId'
        ),
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
        quantity,
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        requestedItem: mapFreshservice(data.requested_item, FRESHSERVICE_REQUESTED_ITEM_PROPERTIES),
      },
    }
  },
  outputs: {
    requestedItem: {
      type: 'object',
      description: 'The requested item',
      properties: FRESHSERVICE_REQUESTED_ITEM_PROPERTIES,
    },
  },
}
