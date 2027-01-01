import { FRESHDESK_CONTACT_PROPERTIES } from '@/tools/freshdesk/outputs'
import {
  FRESHDESK_CONTACT_ID_PARAM,
  FRESHDESK_CONTACT_PARAMS,
  freshdeskContactBody,
} from '@/tools/freshdesk/params'
import type {
  FreshdeskContactResponse,
  FreshdeskUpdateContactParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  mapFreshworksFields,
  requireChanges,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskUpdateContactTool: ToolConfig<
  FreshdeskUpdateContactParams,
  FreshdeskContactResponse
> = {
  id: 'freshdesk_update_contact',
  name: 'Freshdesk Update Contact',
  description: 'Change the details of a contact. Only the fields given are changed.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_CONTACT_ID_PARAM,
    ...FRESHDESK_CONTACT_PARAMS,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(params.domain, `/contacts/${freshdeskId(params.contactId, 'contactId')}`),
    method: 'PUT',
    body: (params) => requireChanges(freshdeskContactBody(params)),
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
