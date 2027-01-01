import { FRESHDESK_CUSTOMER_FIELD_PROPERTIES } from '@/tools/freshdesk/outputs'
import type { FreshdeskAuthParams, FreshdeskFieldsResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskUrl,
  mapFreshdeskList,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskListCompanyFieldsTool: ToolConfig<
  FreshdeskAuthParams,
  FreshdeskFieldsResponse
> = {
  id: 'freshdesk_list_company_fields',
  name: 'Freshdesk List Company Fields',
  description:
    'List the built-in and custom company fields with their names and allowed values, for use in custom fields and Filter Companies queries.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: { ...FRESHDESK_AUTH_PARAMS },
  request: {
    ...FRESHDESK_READ,
    url: (params) => freshdeskUrl(params.domain, '/company_fields'),
  },
  transformResponse: async (response) => ({
    success: true,
    output: {
      fields: mapFreshdeskList(await response.json(), FRESHDESK_CUSTOMER_FIELD_PROPERTIES),
    },
  }),
  outputs: {
    fields: {
      type: 'array',
      description: 'Company fields',
      items: { type: 'object', properties: FRESHDESK_CUSTOMER_FIELD_PROPERTIES },
    },
  },
}
