import { FRESHDESK_COMPANY_ID_PARAM } from '@/tools/freshdesk/params'
import type { FreshdeskCompanyIdParams, FreshdeskCompanyIdResponse } from '@/tools/freshdesk/types'
import {
  FRESHDESK_AUTH_PARAMS,
  FRESHDESK_OAUTH,
  FRESHDESK_WRITE,
  freshdeskId,
  freshdeskUrl,
  parseFreshdeskId,
} from '@/tools/freshdesk/utils'
import { FRESHWORKS_ERROR_EXTRACTOR } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const freshdeskDeleteCompanyTool: ToolConfig<
  FreshdeskCompanyIdParams,
  FreshdeskCompanyIdResponse
> = {
  id: 'freshdesk_delete_company',
  name: 'Freshdesk Delete Company',
  description:
    'Delete a company for good. Its contacts are kept but no longer linked to it. This cannot be undone.',
  version: '1.0.0',
  effect: 'write',
  oauth: FRESHDESK_OAUTH,
  errorExtractor: FRESHWORKS_ERROR_EXTRACTOR,
  params: {
    ...FRESHDESK_AUTH_PARAMS,
    ...FRESHDESK_COMPANY_ID_PARAM,
  },
  request: {
    ...FRESHDESK_WRITE,
    url: (params) =>
      freshdeskUrl(params.domain, `/companies/${freshdeskId(params.companyId, 'companyId')}`),
    method: 'DELETE',
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { companyId: parseFreshdeskId(params?.companyId) ?? '' },
  }),
  outputs: {
    companyId: { type: 'string', description: 'ID of the deleted company' },
  },
}
