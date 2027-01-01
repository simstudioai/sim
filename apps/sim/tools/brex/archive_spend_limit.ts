import type { BrexArchiveSpendLimitResponse, BrexGetSpendLimitParams } from '@/tools/brex/types'
import { BREX_API_BASE, buildBrexHeaders, parseBrexOptionalJson } from '@/tools/brex/utils'
import { BREX_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const brexArchiveSpendLimitTool: ToolConfig<
  BrexGetSpendLimitParams,
  BrexArchiveSpendLimitResponse
> = {
  id: 'brex_archive_spend_limit',
  name: 'Brex Archive Spend Limit',
  description:
    'Archive a Brex spend limit so it can no longer be used for future expenses and is removed from the UI',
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
    spendLimitId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the spend limit to archive',
    },
  },

  request: {
    url: (params) =>
      `${BREX_API_BASE}/v2/spend_limits/${safeUrlPathSegment(params.spendLimitId, 'spendLimitId')}/archive`,
    method: 'POST',
    headers: (params) => buildBrexHeaders(params.apiKey),
  },

  transformResponse: async (response, params) => {
    const data = await parseBrexOptionalJson(response)
    return {
      success: true,
      output: {
        id: (data.id as string | undefined) ?? params?.spendLimitId ?? '',
        status: (data.status as string | undefined) ?? 'ARCHIVED',
      },
    }
  },

  outputs: {
    id: { type: 'string', description: 'ID of the archived spend limit' },
    status: {
      type: 'string',
      description: 'Status of the spend limit after archiving',
      optional: true,
    },
  },
}
