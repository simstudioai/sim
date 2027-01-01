import { FRESHDESK_CONTACT_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_CONTACT_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskContactIdParams, FreshdeskContactResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetContactTool: ToolConfig<
  FreshdeskContactIdParams,
  FreshdeskContactResponse
> = {
  id: 'freshdesk_get_contact',
  name: 'Freshdesk Get Contact',
  description: 'Read a contact by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_CONTACT_ID_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, `/contacts/${freshdeskId(params.contactId, 'contactId')}`),
  },
  transformResponse: async (response) => ({
    success: true,
    output: { contact: mapFreshworksFields(await response.json(), FRESHDESK_CONTACT_PROPERTIES) },
  }),
  outputs: {
    contact: {
      type: 'object',
      description: 'The contact',
      properties: FRESHDESK_CONTACT_PROPERTIES,
    },
  },
}
