import { duoRequest } from '@/tools/duo/request'
import type { DuoAddPhoneToUserParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH, duoText } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoAddPhoneToUserTool: ToolConfig<DuoAddPhoneToUserParams, ToolResponse> = {
  id: 'duo_add_phone_to_user',
  name: 'Duo Add Phone to User',
  description: 'Let a user sign in with a phone.',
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
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/phones`,
    body: { phone_id: duoText(params.phoneId, 'phoneId') },
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: { added: true, userId: params?.userId ?? null, phoneId: params?.phoneId ?? null },
    }
  },
  outputs: {
    added: { type: 'boolean', description: 'Whether the phone was added' },
    userId: { type: 'string', description: 'User ID', optional: true },
    phoneId: { type: 'string', description: 'Phone ID', optional: true },
  },
}
