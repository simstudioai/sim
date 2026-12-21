import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { COMPANY_ENRICH_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoEnrichCompaniesParams,
  ZoomInfoEnrichCompaniesResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoEnrichCompaniesTool: InternalToolConfig<
  ZoomInfoEnrichCompaniesParams,
  ZoomInfoEnrichCompaniesResponse
> = {
  id: 'zoominfo_enrich_companies',
  name: 'ZoomInfo Enrich Companies',
  description:
    'Enrich up to 25 companies in one request with detailed firmographics, industry, financials, and more.',
  version: '1.0.0',
  effect: 'read',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    matchCompanyInput: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array (1-25 items) of company matching criteria, e.g. [{"companyName":"Acme","companyWebsite":"http://www.acme.com"}]. Accepts companyId, companyName, companyWebsite, companyTicker, companyPhone, companyFax, companyStreet, companyCity, companyState, companyZipCode, companyCountry, and ipAddress.',
    },
    outputFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array or comma-separated list of fields to return (e.g. ["id","name","website","revenue","employeeCount"]). Defaults to a standard firmographic set if omitted. Use Lookup Enrich Fields to list them.',
    },
  },

  operation: {
    input: (params) => params,
  },

  transformResponse: async (response: Response) => {
    const { data } = await transformZoomInfoResponse(response)
    return { success: true, output: { results: extractDataArray(data) } }
  },

  outputs: {
    results: COMPANY_ENRICH_OUTPUT,
  },
}
