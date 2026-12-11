import { duoRequest } from '@/tools/duo/request'
import type { DuoDeleteBypassCodeParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoDeleteBypassCodeTool: ToolConfig<DuoDeleteBypassCodeParams, ToolResponse> = {
  id: 'duo_delete_bypass_code',
  name: 'Duo Delete Bypass Code',
  description: 'Delete one bypass code so it stops working.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    bypassCodeId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Bypass code ID from List Bypass Codes',
    },
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/bypass_codes/${safeUrlPathSegment(params.bypassCodeId, 'bypassCodeId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { deleted: true, bypassCodeId: params?.bypassCodeId ?? null } }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the code was deleted' },
    bypassCodeId: { type: 'string', description: 'Bypass code ID', optional: true },
  },
}
