import type { BrexGetSpendLimitParams, BrexGetSpendLimitResponse } from '@/tools/brex/types'
import { BREX_SPEND_LIMIT_OUTPUTS } from '@/tools/brex/types'
import {
  BREX_API_BASE,
  buildBrexHeaders,
  mapBrexSpendLimit,
  parseBrexJson,
} from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexGetSpendLimitTool: ToolConfig<BrexGetSpendLimitParams, BrexGetSpendLimitResponse> =
  {
    id: 'brex_get_spend_limit',
    name: 'Brex Get Spend Limit',
    description: 'Get a Brex spend limit by its ID',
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
      spendLimitId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'ID of the spend limit to fetch',
      },
    },

    request: {
      url: (params) =>
        `${BREX_API_BASE}/v2/spend_limits/${safeUrlPathSegment(params.spendLimitId, 'spendLimitId')}`,
      method: 'GET',
      headers: (params) => buildBrexHeaders(params.apiKey),
    },

    transformResponse: async (response) => {
      const data = await parseBrexJson(response)
      return { success: true, output: mapBrexSpendLimit(data) }
    },

    outputs: BREX_SPEND_LIMIT_OUTPUTS,
  }
