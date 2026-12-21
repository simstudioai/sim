import { DUO_USER_PROPERTIES, mapDuoUser } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetUserParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetUserTool: ToolConfig<DuoGetUserParams, ToolResponse> = {
  id: 'duo_get_user',
  name: 'Duo Get User',
  description: 'Get one Duo user with their groups, phones, and authenticators.',
  version: '1.0.0',
  effect: 'read',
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
  request: duoRequest('GET', (params) => ({
    path: `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { user: mapDuoUser(record) } }
  },
  outputs: {
    user: {
      type: 'object',
      description: 'The user',
      properties: DUO_USER_PROPERTIES,
    },
  },
}
