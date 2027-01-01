import { FRESHDESK_COMPANY_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_COMPANY_PARAMS, freshdeskCompanyBody } from '@/tools/freshdesk/params'
import type {
  FreshdeskCompanyResponse,
  FreshdeskCreateCompanyParams,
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

export const freshdeskCreateCompanyTool: ToolConfig<
  FreshdeskCreateCompanyParams,
  FreshdeskCompanyResponse
> = {
  id: 'freshdesk_create_company',
  name: 'Freshdesk Create Company',
  description: 'Add a company, so the tickets of its contacts can be grouped under it.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...requireParams(FRESHDESK_COMPANY_PARAMS, ['name']),
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) => freshdeskUrl(params.domain, '/companies'),
    method: 'POST',
    body: (params) => {
      const body = freshdeskCompanyBody(params)
      if (!body.name) throw new Error('name is required')
      return body
    },
  },
  transformResponse: async (response) => ({
    success: true,
    output: { company: mapFreshworksFields(await response.json(), FRESHDESK_COMPANY_PROPERTIES) },
  }),
  outputs: {
    company: {
      type: 'object',
      description: 'The company',
      properties: FRESHDESK_COMPANY_PROPERTIES,
    },
  },
}
