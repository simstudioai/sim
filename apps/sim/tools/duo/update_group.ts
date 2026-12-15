import { DUO_GROUP_PROPERTIES, mapDuoGroup } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoUpdateGroupParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoChanges, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoUpdateGroupTool: ToolConfig<DuoUpdateGroupParams, ToolResponse> = {
  id: 'duo_update_group',
  name: 'Duo Update Group',
  description:
    'Change a Duo group. Its status applies to every member: Bypass turns MFA off for all of them.',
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
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New group name',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New description',
    },
    groupStatus: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Sign-in status for every member: Active (must do MFA), Bypass (signs in WITHOUT MFA), or Disabled (cannot sign in)',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/groups/${safeUrlPathSegment(params.groupId, 'groupId')}`,
    body: duoChanges({
      name: params.name,
      desc: params.description,
      status: params.groupStatus,
    }),
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { group: mapDuoGroup(record) } }
  },
  outputs: {
    group: {
      type: 'object',
      description: 'The group',
      properties: DUO_GROUP_PROPERTIES,
    },
  },
}
