import { DUO_GROUP_PROPERTIES, mapDuoGroup } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoCreateGroupParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoFields, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoCreateGroupTool: ToolConfig<DuoCreateGroupParams, ToolResponse> = {
  id: 'duo_create_group',
  name: 'Duo Create Group',
  description: 'Create a Duo group.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    name: { type: 'string', required: true, visibility: 'user-or-llm', description: 'Group name' },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Group description',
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
    path: '/admin/v1/groups',
    body: duoFields({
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
