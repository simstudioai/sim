import { toArray, toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_FIELD_PROPERTIES } from '@/tools/freshservice/outputs'
import type {
  FreshserviceFieldsResponse,
  FreshserviceListTicketFieldsParams,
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

export const freshserviceListTicketFieldsTool: ToolConfig<
  FreshserviceListTicketFieldsParams,
  FreshserviceFieldsResponse
> = {
  id: 'freshservice_list_ticket_fields',
  name: 'Freshservice List Ticket Fields',
  description:
    'List ticket fields, with the names and allowed values of custom fields and statuses.',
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
      description: 'Workspace ID; global fields and the primary workspace when omitted',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(params.domain, '/ticket_form_fields', {
        workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
      }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: {
        fields: toArray(data.ticket_fields).map((entry) =>
          mapFreshservice(entry, FRESHSERVICE_TICKET_FIELD_PROPERTIES)
        ),
      },
    }
  },
  outputs: {
    fields: {
      type: 'array',
      description: 'Ticket fields',
      items: { type: 'object', properties: FRESHSERVICE_TICKET_FIELD_PROPERTIES },
    },
  },
}
