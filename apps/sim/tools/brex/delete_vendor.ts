import type { BrexDeleteVendorResponse, BrexGetVendorParams } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, parseBrexOptionalJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexDeleteVendorTool: ToolConfig<BrexGetVendorParams, BrexDeleteVendorResponse> = {
  id: 'brex_delete_vendor',
  name: 'Brex Delete Vendor',
  description: 'Delete a vendor from the Brex account',
  version: '1.0.0',
  effect: 'write',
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
      description: 'ID of the vendor to delete',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v1/vendors/${safeUrlPathSegment(params.vendorId, 'vendorId')}`,
    method: 'DELETE',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response, params) => {
    await parseBrexOptionalJson(response)
    return {
      success: true,
      output: { id: String(params?.vendorId ?? '').trim(), deleted: true },
    }
  },

  outputs: {
    id: { type: 'string', description: 'ID of the deleted vendor' },
    deleted: { type: 'boolean', description: 'Whether the vendor was deleted' },
  },
}
