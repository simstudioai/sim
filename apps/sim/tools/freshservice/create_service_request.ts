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
import { freshworksNumericId } from '@/tools/shared/freshworks'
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
      description:
        "Requester's email address; a new contact is created for an unknown one. Leave empty to place the request as the user whose API key is connected",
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
      description:
        'Freshservice for MSPs only: ID of the client the request is for. Leave empty on other plans, where the request goes to the item workspace',
    },
    subject: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Subject, up to 255 characters; the item's subject template when omitted",
    },
    fromDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Loaner items only, and required for them: when the loan starts (ISO 8601), in the future',
    },
    toDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Loaner items only, and required for them: when the loan ends (ISO 8601)',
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
    body: (params) => ({
      // Freshservice requires the email key and refuses an empty string; null requests as yourself.
      email: params.email?.trim() || null,
      ...freshserviceBody({
        requested_for: params.requestedFor?.trim(),
        quantity: freshserviceNumber(params.quantity, 'quantity') ?? 1,
        custom_fields: freshserviceObject(params.customFields, 'customFields'),
        child_items: freshserviceArray(params.childItems, 'childItems'),
        parent_ticket_id: params.parentTicketId
          ? freshworksNumericId(
              freshserviceId(params.parentTicketId, 'parentTicketId'),
              'parentTicketId'
            )
          : undefined,
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
        subject: params.subject,
        from_date: params.fromDate,
        to_date: params.toDate,
      }),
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
