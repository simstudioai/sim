import { duoRequest } from '@/tools/duo/request'
import type { DuoDeleteUserParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoDeleteUserTool: ToolConfig<DuoDeleteUserParams, ToolResponse> = {
  id: 'duo_delete_user',
  name: 'Duo Delete User',
  description:
    'Permanently delete a Duo user at once, with no way back. Prefer Send Users to Trash, which can be undone for seven days.',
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
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { deleted: true, userId: params?.userId ?? null } }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the user was deleted or did not exist' },
    userId: { type: 'string', description: 'User ID', optional: true },
  },
}
