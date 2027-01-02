import { toRecord } from '@sim/utils/object'
import { FRESHSALES_CONTACT_PROPERTIES } from '@/tools/freshsales/outputs'
import { FRESHSALES_CONTACT_PARAMS, freshsalesContactBody } from '@/tools/freshsales/params'
import type {
  FreshsalesContactResponse,
  FreshsalesCreateContactParams,
} from '@/tools/freshsales/types'
import {
  FRESHSALES_AUTH_PARAMS,
  FRESHSALES_ERROR_EXTRACTOR,
  FRESHSALES_OAUTH,
  FRESHSALES_WRITE,
  freshsalesUrl,
} from '@/tools/freshsales/utils'
import { mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshsalesCreateContactTool: ToolConfig<
  FreshsalesCreateContactParams,
  FreshsalesContactResponse
> = {
  id: 'freshsales_create_contact',
  name: 'Freshsales Create Contact',
  description:
    'Create a contact. Freshsales needs an email, an emails list, a mobile number, a Twitter username or an external ID to identify them.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHSALES_OAUTH,
  errorExtractor: FRESHSALES_ERROR_EXTRACTOR,
  params: {
    ...FRESHSALES_AUTH_PARAMS,
    ...FRESHSALES_CONTACT_PARAMS,
  },
  request: {
    ...FRESHSALES_WRITE,
    url: (params) => freshsalesUrl(params.domain, '/contacts'),
    method: 'POST',
    body: (params) => {
      const contact = freshsalesContactBody(params)
      const emails = contact.emails
      const hasEmails = Array.isArray(emails) && emails.length > 0
      if (
        !contact.email &&
        !hasEmails &&
        !contact.mobile_number &&
        !contact.twitter &&
        !contact.external_id
      ) {
        throw new Error(
          'Provide an email, emails, a mobile number, a Twitter username or an external ID'
        )
      }
      return { contact }
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    return {
      success: true,
      output: { contact: mapFreshworksFields(data.contact, FRESHSALES_CONTACT_PROPERTIES) },
    }
  },
  outputs: {
    contact: {
      type: 'object',
      description: 'The new contact',
      properties: FRESHSALES_CONTACT_PROPERTIES,
    },
  },
}
