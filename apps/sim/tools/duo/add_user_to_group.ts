import { duoRequest } from '@/tools/duo/request'
import type { DuoAddUserToGroupParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH, duoText } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoAddUserToGroupTool: ToolConfig<DuoAddUserToGroupParams, ToolResponse> = {
  id: 'duo_add_user_to_group',
  name: 'Duo Add User to Group',
  description: 'Add a user to a group.',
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
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo group ID, starting with DG',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/groups`,
    body: { group_id: duoText(params.groupId, 'groupId') },
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: { added: true, userId: params?.userId ?? null, groupId: params?.groupId ?? null },
    }
  },
  outputs: {
    added: { type: 'boolean', description: 'Whether the user was added' },
    userId: { type: 'string', description: 'User ID', optional: true },
    groupId: { type: 'string', description: 'Group ID', optional: true },
  },
}
