import { duoRequest } from '@/tools/duo/request'
import type { DuoDeleteHardwareTokenParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoDeleteHardwareTokenTool: ToolConfig<DuoDeleteHardwareTokenParams, ToolResponse> = {
  id: 'duo_delete_hardware_token',
  name: 'Duo Delete Hardware Token',
  description:
    'Delete a hardware token for everyone who uses it. Duo-supplied D-100 tokens cannot be deleted.',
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
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/tokens/${safeUrlPathSegment(params.tokenId, 'tokenId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { deleted: true, tokenId: params?.tokenId ?? null } }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the token was deleted or did not exist' },
    tokenId: { type: 'string', description: 'Hardware token ID', optional: true },
  },
}
