import { FRESHDESK_CONTACT_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_CONTACT_PARAMS, freshdeskContactBody } from '@/tools/freshdesk/params'
import type {
  FreshdeskContactResponse,
  FreshdeskCreateContactParams,
} from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  mapFreshworksFields,
  requireParams,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

const IDENTIFIERS = ['email', 'phone', 'mobile', 'twitter_id', 'unique_external_id'] as const

export const freshdeskCreateContactTool: ToolConfig<
  FreshdeskCreateContactParams,
  FreshdeskContactResponse
> = {
  id: 'freshdesk_create_contact',
  name: 'Freshdesk Create Contact',
  description:
    'Add a contact (customer). Give a name and at least one of email, phone, mobile, Twitter handle or external ID.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...requireParams(FRESHDESK_CONTACT_PARAMS, ['name']),
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) => freshdeskUrl(params.domain, '/contacts'),
    method: 'POST',
    body: (params) => {
      const body = freshdeskContactBody(params)
      if (!body.name) throw new Error('name is required')
      if (!IDENTIFIERS.some((field) => body[field] !== undefined)) {
        throw new Error(
          'Provide the email, phone, mobile, twitterId or uniqueExternalId of the contact'
        )
      }
      return body
    },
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
