import { duoRequest } from '@/tools/duo/request'
import type { DuoRemovePhoneFromUserParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoRemovePhoneFromUserTool: ToolConfig<DuoRemovePhoneFromUserParams, ToolResponse> = {
  id: 'duo_remove_phone_from_user',
  name: 'Duo Remove Phone from User',
  description: 'Stop a user signing in with a phone. The phone itself stays in Duo.',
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
    phoneId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo phone ID, starting with DP',
    },
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: { removed: true, userId: params?.userId ?? null, phoneId: params?.phoneId ?? null },
    }
  },
  outputs: {
    removed: { type: 'boolean', description: 'Whether the phone is no longer theirs' },
    userId: { type: 'string', description: 'User ID', optional: true },
    phoneId: { type: 'string', description: 'Phone ID', optional: true },
  },
}
