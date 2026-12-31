import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceCreateServiceRequestParams,
  FreshserviceServiceRequestResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_WRITE,
  freshserviceArray,
  freshserviceBody,
  freshserviceId,
  freshserviceNumber,
  freshserviceObject,
  freshserviceUrl,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { ToolConfig } from '@/tools/types'

export const freshserviceCreateServiceRequestTool: ToolConfig<
  FreshserviceCreateServiceRequestParams,
  FreshserviceServiceRequestResponse
> = {
  id: 'freshservice_create_service_request',
  name: 'Freshservice Create Service Request',
  description: 'Request an item from the service catalog.',
  version: '1.0.0',
  effect: 'write',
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
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Requester's email address; the API key's agent when omitted",
    },
    requestedFor: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address of the person it is for',
    },
    quantity: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'How many (default 1)',
    },
    customFields: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Request form values by field name, from Get Service Item. Fields hidden in the portal but marked required must be filled too',
    },
    childItems: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON array of bundled items, each with service_item_id',
    },
    parentTicketId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'ID of a parent ticket, to raise this as a child request',
    },
    workspaceId: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workspace ID; the primary workspace when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_WRITE,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/service_catalog/items/${freshserviceId(params.serviceItemId, 'serviceItemId')}/place_request`
      ),
    method: 'POST',
    body: (params) =>
      freshserviceBody({
        email: params.email?.trim(),
        requested_for: params.requestedFor?.trim(),
        quantity: freshserviceNumber(params.quantity, 'quantity') ?? 1,
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
        child_items: freshserviceArray(params.childItems, 'childItems'),
        parent_ticket_id: params.parentTicketId
          ? Number(freshserviceId(params.parentTicketId, 'parentTicketId'))
          : undefined,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        serviceRequest: mapFreshservice(data.service_request, FRESHSERVICE_TICKET_PROPERTIES),
      },
    }
  },
  outputs: {
    serviceRequest: {
      type: 'object',
      description: 'The service request, which is a ticket',
      properties: FRESHSERVICE_TICKET_PROPERTIES,
    },
  },
}
