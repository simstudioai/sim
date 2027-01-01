import type { BrexGetTransferParams, BrexGetTransferResponse } from '@/tools/brex/types'
import { BREX_TRANSFER_OUTPUTS } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, mapBrexTransfer, parseBrexJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexGetTransferTool: ToolConfig<BrexGetTransferParams, BrexGetTransferResponse> = {
  id: 'brex_get_transfer',
  name: 'Brex Get Transfer',
  description: 'Get a Brex money transfer by its ID',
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
    transferId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the transfer to fetch',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v1/transfers/${safeUrlPathSegment(params.transferId, 'transferId')}`,
    method: 'GET',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response) => {
    const data = await parseBrexJson(response)
    return { success: true, output: mapBrexTransfer(data) }
  },

  outputs: BREX_TRANSFER_OUTPUTS,
}
