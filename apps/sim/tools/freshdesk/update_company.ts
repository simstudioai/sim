import { FRESHDESK_COMPANY_PROPERTIES } from '@/tools/freshdesk/outputs'
import {
  FRESHDESK_COMPANY_ID_PARAM,
  FRESHDESK_COMPANY_PARAMS,
  freshdeskCompanyBody,
} from '@/tools/freshdesk/params'
import type {
  FreshdeskCompanyResponse,
  FreshdeskUpdateCompanyParams,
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

export const freshdeskUpdateCompanyTool: ToolConfig<
  FreshdeskUpdateCompanyParams,
  FreshdeskCompanyResponse
> = {
  id: 'freshdesk_update_company',
  name: 'Freshdesk Update Company',
  description: 'Change the details of a company. Only the fields given are changed.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_COMPANY_ID_PARAM,
    ...FRESHDESK_COMPANY_PARAMS,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(params.domain, `/companies/${freshdeskId(params.companyId, 'companyId')}`),
    method: 'PUT',
    body: (params) => requireChanges(freshdeskCompanyBody(params)),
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
