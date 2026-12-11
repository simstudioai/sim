import { duoRequest } from '@/tools/duo/request'
import type { DuoRemoveUserFromGroupParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoRemoveUserFromGroupTool: ToolConfig<DuoRemoveUserFromGroupParams, ToolResponse> = {
  id: 'duo_remove_user_from_group',
  name: 'Duo Remove User from Group',
  description: 'Remove a user from a group.',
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
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/groups/${safeUrlPathSegment(params.groupId, 'groupId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return {
      success: true,
      output: { removed: true, userId: params?.userId ?? null, groupId: params?.groupId ?? null },
    }
  },
  outputs: {
    removed: { type: 'boolean', description: 'Whether the user is no longer in the group' },
    userId: { type: 'string', description: 'User ID', optional: true },
    groupId: { type: 'string', description: 'Group ID', optional: true },
  },
}
