import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_REQUESTED_ITEM_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceRequestedItemResponse,
  FreshserviceUpdateRequestedItemParams,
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
import type { ToolConfig } from '@/tools/types'

export const freshserviceUpdateRequestedItemTool: ToolConfig<
  FreshserviceUpdateRequestedItemParams,
  FreshserviceRequestedItemResponse
> = {
  id: 'freshservice_update_requested_item',
  name: 'Freshservice Update Requested Item',
  description: 'Change the quantity, stage or form values of an item in a service request.',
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
    requestedItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Requested item ID, from List Requested Items',
    },
    quantity: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many',
    },
    stage: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        '1 requested, 2 delivered, 3 cancelled, 4 fulfilled, 5 partially fulfilled. For loaner items: 1 requested, 2 reserved, 3 delivered, 4 cancelled, 5 returned',
    },
    remarks: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Why the item is cancelled, up to 255 characters; required with the cancelled stage and accepted only with it',
    },
    fromDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Loaner items only: new start of the loan (ISO 8601)',
    },
    toDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Loaner items only: new end of the loan (ISO 8601)',
    },
    locationId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Loaner items only: location ID',
    },
    customFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'Request form values by field name',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/tickets/${freshserviceId(params.ticketId, 'ticketId')}/requested_items/${freshserviceId(params.requestedItemId, 'requestedItemId')}`
      ),
    method: 'PUT',
    body: (params) =>
      freshserviceBody({
        quantity: freshserviceNumber(params.quantity, 'quantity'),
        stage: freshserviceNumber(params.stage, 'stage'),
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
        remarks: params.remarks,
        from_date: params.fromDate,
        to_date: params.toDate,
        location_id: freshserviceNumber(params.locationId, 'locationId'),
      }),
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
