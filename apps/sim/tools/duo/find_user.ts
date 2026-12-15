import { DUO_USER_PROPERTIES, mapDuoUser } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoFindUserParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoLookup, readDuoPage } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoFindUserTool: ToolConfig<DuoFindUserParams, ToolResponse> = {
  id: 'duo_find_user',
  name: 'Duo Find User',
  description: 'Find one Duo user by username, alias, or email.',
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
      description: 'Username or alias. Provide this or email',
    },
    email: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Email address. Provide this or username',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: '/admin/v1/users',
    query: duoLookup(params),
  })),
  transformResponse: async (response) => {
    const { items } = await readDuoPage(response)
    if (items.length > 1) throw new Error('Duo found more than one user')
    return {
      success: true,
      output: { found: items.length === 1, user: items[0] ? mapDuoUser(items[0]) : null },
    }
  },
  outputs: {
    found: { type: 'boolean', description: 'Whether a user matched' },
    user: {
      type: 'object',
      description: 'The user, or null when none matched',
      nullable: true,
      properties: DUO_USER_PROPERTIES,
    },
  },
}
