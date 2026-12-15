import { toRecord } from '@sim/utils/object'
import { FRESHSERVICE_TICKET_PROPERTIES } from '@/tools/freshservice/outputs'
import { FRESHSERVICE_NEW_TICKET_PARAMS } from '@/tools/freshservice/params'
import type {
  FreshserviceCreateTicketParams,
  FreshserviceTicketResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  freshserviceNewTicketBody,
  mapFreshservice,
} from '@/tools/freshservice/utils'
import type { InternalToolConfig } from '@/tools/types'

export const freshserviceCreateTicketTool: InternalToolConfig<
  FreshserviceCreateTicketParams,
  FreshserviceTicketResponse
> = {
  id: 'freshservice_create_ticket',
  name: 'Freshservice Create Ticket',
  description: 'Create a ticket, optionally with files attached.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    ...FRESHSERVICE_NEW_TICKET_PARAMS,
    assetIds: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated display IDs of assets to link',
    },
    files: {
      type: 'file[]',
      required: false,
      visibility: 'user-or-llm',
      description: 'Files to attach, up to 40 MB in total',
    },
  },
  operation: {
    input: (params) => ({
      domain: params.domain,
      accessToken: params.accessToken,
      body: freshserviceNewTicketBody(params),
      files: params.files,
    }),
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { ticket: mapFreshservice(data.ticket, FRESHSERVICE_TICKET_PROPERTIES) },
    }
  },
  outputs: {
    ticket: {
      type: 'object',
      description: 'The ticket',
      properties: FRESHSERVICE_TICKET_PROPERTIES,
    },
  },
}
