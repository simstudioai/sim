import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { CORPORATE_HIERARCHY_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoEnrichCorporateHierarchyParams,
  ZoomInfoEnrichCorporateHierarchyResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoEnrichCorporateHierarchyTool: InternalToolConfig<
  ZoomInfoEnrichCorporateHierarchyParams,
  ZoomInfoEnrichCorporateHierarchyResponse
> = {
  id: 'zoominfo_enrich_corporate_hierarchy',
  name: 'ZoomInfo Enrich Corporate Hierarchy',
  description: 'Get the parent companies, subsidiaries, and locations of up to 25 companies.',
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
        'JSON array (1-25 items) of companies, each with companyId, companyName, or companyWebsite, e.g. [{"companyId":344589814}]',
    },
    outputFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array or comma-separated list of fields to return: companyId, familyTree, parentage. Defaults to all three.',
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
    results: CORPORATE_HIERARCHY_OUTPUT,
  },
}
