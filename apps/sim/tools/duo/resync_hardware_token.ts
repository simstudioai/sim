import { duoRequest } from '@/tools/duo/request'
import type { DuoResyncHardwareTokenParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH, duoText } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoResyncHardwareTokenTool: ToolConfig<DuoResyncHardwareTokenParams, ToolResponse> = {
  id: 'duo_resync_hardware_token',
  name: 'Duo Resync Hardware Token',
  description: 'Resynchronize an HOTP or D-100 token from three codes it shows in a row.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    tokenId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Hardware token ID',
    },
    code1: { type: 'string', required: true, visibility: 'user-or-llm', description: 'First code' },
    code2: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Second code',
    },
    code3: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Third code' },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/tokens/${safeUrlPathSegment(params.tokenId, 'tokenId')}/resync`,
    body: {
      code1: duoText(params.code1, 'First code'),
      code2: duoText(params.code2, 'Second code'),
      code3: duoText(params.code3, 'Third code'),
    },
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { resynced: true, tokenId: params?.tokenId ?? null } }
  },
  outputs: {
    resynced: { type: 'boolean', description: 'Whether the token was resynchronized' },
    tokenId: { type: 'string', description: 'Hardware token ID', optional: true },
  },
}
