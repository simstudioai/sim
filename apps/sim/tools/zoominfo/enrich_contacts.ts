import { ZOOMINFO_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { InternalToolConfig } from '@/tools/types'
import { CONTACT_ENRICH_OUTPUT } from '@/tools/zoominfo/outputs'
import { zoominfoAuthParams } from '@/tools/zoominfo/params'
import type {
  ZoomInfoEnrichContactsParams,
  ZoomInfoEnrichContactsResponse,
} from '@/tools/zoominfo/types'
import { extractDataArray, transformZoomInfoResponse } from '@/tools/zoominfo/utils'

export const zoominfoEnrichContactsTool: InternalToolConfig<
  ZoomInfoEnrichContactsParams,
  ZoomInfoEnrichContactsResponse
> = {
  id: 'zoominfo_enrich_contacts',
  name: 'ZoomInfo Enrich Contacts',
  description:
    'Enrich up to 25 contacts in one request with verified emails, phone numbers, job details, and more.',
  version: '1.0.0',
  effect: 'write',
  oauth: ZOOMINFO_CREDENTIAL_OAUTH,

  params: {
    ...zoominfoAuthParams,
    matchPersonInput: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'JSON array (1-25 items) of contact matching criteria, e.g. [{"firstName":"Jane","lastName":"Doe","companyName":"Acme"}]. Accepts personId, fullName, firstName, lastName, emailAddress, phone, jobTitle, hashedEmail, externalURL, companyId, companyName, lastUpdatedDateAfter, validDateAfter, and contactAccuracyScoreMin.',
    },
    outputFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array or comma-separated list of fields to return (e.g. ["id","firstName","email","phone","jobTitle"]). Defaults to a standard contact set if omitted. Use Lookup Enrich Fields to list them.',
    },
    requiredFields: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'JSON array or comma-separated list of fields that must exist in results (e.g. ["email"])',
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
    results: CONTACT_ENRICH_OUTPUT,
  },
}
