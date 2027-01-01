import { FRESHDESK_TICKET_FIELD_PROPERTIES } from '@/tools/freshdesk/outputs'
import type {
  FreshdeskFieldsResponse,
  FreshdeskListTicketFieldsParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListTicketFieldsTool: ToolConfig<
  FreshdeskListTicketFieldsParams,
  FreshdeskFieldsResponse
> = {
  id: 'freshdesk_list_ticket_fields',
  name: 'Freshdesk List Ticket Fields',
  description:
    'List the built-in and custom ticket fields with their names and allowed values, for use in custom fields and filter queries.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    fieldType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only fields of this type, such as default_status or custom_dropdown',
    },
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, '/ticket_fields', { type: params.fieldType?.trim() }),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { fields: mapFreshdeskList(await response.json(), FRESHDESK_TICKET_FIELD_PROPERTIES) },
  }),
  outputs: {
    fields: {
      type: 'array',
      description: 'Ticket fields',
      items: { type: 'object', properties: FRESHDESK_TICKET_FIELD_PROPERTIES },
    },
  },
}
