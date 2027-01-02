import type { BrexGetVendorParams, BrexGetVendorResponse } from '@/tools/brex/types'
import { BREX_VENDOR_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexVendor, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexGetVendorTool: ToolConfig<BrexGetVendorParams, BrexGetVendorResponse> = {
  id: 'brex_get_vendor',
  name: 'Brex Get Vendor',
  description: 'Get a Brex vendor by its ID',
  version: '1.0.0',
  effect: 'read',
  oauth: BREX_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Brex user token (generated from Developer Settings in the Brex dashboard)',
    },
    vendorId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the vendor to fetch',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v1/vendors/${safeUrlPathSegment(params.vendorId, 'vendorId')}`,
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexVendor(data) }
  },

  outputs: BREX_VENDOR_OUTPUTS,
}
