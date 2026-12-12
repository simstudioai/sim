import { duoRequest } from '@/tools/duo/request'
import type { DuoAddHardwareTokenToUserParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH, duoText } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoAddHardwareTokenToUserTool: ToolConfig<
  DuoAddHardwareTokenToUserParams,
  ToolResponse
> = {
  id: 'duo_add_hardware_token_to_user',
  name: 'Duo Add Hardware Token to User',
  description: 'Let a user sign in with a hardware token.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo user ID, starting with DU',
    },
    tokenId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Hardware token ID',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/tokens`,
    body: { token_id: duoText(params.tokenId, 'tokenId') },
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: { added: true, userId: params?.userId ?? null, tokenId: params?.tokenId ?? null },
    }
  },
  outputs: {
    added: { type: 'boolean', description: 'Whether the token was added' },
    userId: { type: 'string', description: 'User ID', optional: true },
    tokenId: { type: 'string', description: 'Hardware token ID', optional: true },
  },
}
