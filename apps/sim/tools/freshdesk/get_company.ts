import { FRESHDESK_COMPANY_PROPERTIES } from '@/tools/freshdesk/outputs'
import { FRESHDESK_COMPANY_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskCompanyIdParams, FreshdeskCompanyResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_READ,
  freshdeskId,
  freshdeskUrl,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR, mapFreshworksFields } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskGetCompanyTool: ToolConfig<
  FreshdeskCompanyIdParams,
  FreshdeskCompanyResponse
> = {
  id: 'freshdesk_get_company',
  name: 'Freshdesk Get Company',
  description: 'Read a company by ID.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_COMPANY_ID_PARAM,
  },
  request: {
    ...FRESHDESK_READ,
    url: (params) =>
      freshdeskUrl(params.domain, `/companies/${freshdeskId(params.companyId, 'companyId')}`),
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
