import { toStringOrNull } from '@sim/utils/coerce'
import { DUO_PAGE_OUTPUTS } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListGroupMembersParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoPaging, readDuoPage } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoListGroupMembersTool: ToolConfig<DuoListGroupMembersParams, ToolResponse> = {
  id: 'duo_list_group_members',
  name: 'Duo List Group Members',
  description: 'List the users in a group.',
  version: '1.0.0',
  effect: 'read',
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
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Records per page, 1 to 500 (default: 100)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Offset to start from, taken from nextOffset of the previous page',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v2/groups/${safeUrlPathSegment(params.groupId, 'groupId')}/users`,
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: {
        members: items.map((member) => ({
          userId: toStringOrNull(member.user_id),
          username: toStringOrNull(member.username),
        })),
        nextOffset,
        totalObjects,
      },
    }
  },
  outputs: {
    members: {
      type: 'array',
      description: 'Members',
      items: {
        type: 'object',
        properties: {
          userId: { type: 'string', description: 'User ID', nullable: true },
          username: { type: 'string', description: 'Username', nullable: true },
        },
      },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
