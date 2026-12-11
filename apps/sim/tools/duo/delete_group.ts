import { duoRequest } from '@/tools/duo/request'
import type { DuoDeleteGroupParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoDeleteGroupTool: ToolConfig<DuoDeleteGroupParams, ToolResponse> = {
  id: 'duo_delete_group',
  name: 'Duo Delete Group',
  description: 'Delete a Duo group. Its members stay in Duo.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo group ID, starting with DG',
    },
  },
  request: duoRequest('DELETE', (params) => ({
    path: `/admin/v1/groups/${safeUrlPathSegment(params.groupId, 'groupId')}`,
  })),
  transformResponse: async (response, params) => {
    await assertDuoSuccess(response)
    return { success: true, output: { deleted: true, groupId: params?.groupId ?? null } }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the group was deleted or did not exist' },
    groupId: { type: 'string', description: 'Group ID', optional: true },
  },
}
