import { duoRequest } from '@/tools/duo/request'
import type { DuoListUsersParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  DUO_USER_PROPERTIES,
  duoPaging,
  mapDuoUser,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListUsersTool: ToolConfig<DuoListUsersParams, ToolResponse> = {
  id: 'duo_list_users',
  name: 'Duo List Users',
  description: 'List Duo users, or look one up by username, alias, or email.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    username: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Username or alias of one user',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email of one user',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Records per page, 1 to 300 (default: 100)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Offset to start from, taken from nextOffset of the previous page',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: '/admin/v1/users',
    query: {
      username: params.username,
      email: params.email,
      ...duoPaging(params, 300),
    },
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { users: items.map(mapDuoUser), nextOffset, totalObjects },
    }
  },
  outputs: {
    users: {
      type: 'array',
      description: 'Users, empty when none match',
      items: { type: 'object', properties: DUO_USER_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
