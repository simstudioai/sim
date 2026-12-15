import { duoRequest } from '@/tools/duo/request'
import type { DuoRemoveHardwareTokenFromUserParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoRemoveHardwareTokenFromUserTool: ToolConfig<
  DuoRemoveHardwareTokenFromUserParams,
  ToolResponse
> = {
  id: 'duo_remove_hardware_token_from_user',
  name: 'Duo Remove Hardware Token from User',
  description: 'Stop a user signing in with a hardware token. The token stays in Duo.',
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
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/tokens/${safeUrlPathSegment(params.tokenId, 'tokenId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: { removed: true, userId: params?.userId ?? null, tokenId: params?.tokenId ?? null },
    }
  },
  outputs: {
    removed: { type: 'boolean', description: 'Whether the token is no longer theirs' },
    userId: { type: 'string', description: 'User ID', nullable: true },
    tokenId: { type: 'string', description: 'Hardware token ID', nullable: true },
  },
}
