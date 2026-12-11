import { duoRequest } from '@/tools/duo/request'
import type { DuoDeletePhoneParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoDeletePhoneTool: ToolConfig<DuoDeletePhoneParams, ToolResponse> = {
  id: 'duo_delete_phone',
  name: 'Duo Delete Phone',
  description: 'Delete a phone from Duo for everyone who uses it.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    phoneId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo phone ID, starting with DP',
    },
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { deleted: true, phoneId: params?.phoneId ?? null } }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the phone was deleted or did not exist' },
    phoneId: { type: 'string', description: 'Phone ID', optional: true },
  },
}
