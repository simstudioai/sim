import { toStringOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { duoRequest } from '@/tools/duo/request'
import type { DuoTrashUsersParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoList, readDuoResponse } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoTrashUsersTool: ToolConfig<DuoTrashUsersParams, ToolResponse> = {
  id: 'duo_trash_users',
  name: 'Duo Send Users to Trash',
  description:
    'Send up to 100 users to the trash. They can be restored for seven days, then are deleted.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    userIds: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description: 'Array of up to 100 Duo user IDs',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: '/admin/v1/users/bulk_send_to_trash',
    body: { user_id_list: JSON.stringify(duoList(params.userIds, 'user IDs', 100)) },
  })),
  transformResponse: async (response) => {
    const answer = await readDuoResponse(response)
    if (typeof answer === 'string') {
      return { success: true, output: { message: answer, results: [], failedCount: null } }
    }
    if (!Array.isArray(answer)) throw new Error('Duo returned an unexpected response')
    const results = answer.map((entry) => {
      const result = toRecord(entry)
      return {
        userId: toStringOrNull(result.user_id),
        success: result.success === true,
        error: toStringOrNull(result.error),
      }
    })
    return {
      success: true,
      output: {
        message: null,
        results,
        failedCount: results.filter((result) => !result.success).length,
      },
    }
  },
  outputs: {
    message: {
      type: 'string',
      description: 'Summary from Duo, when it sends one instead of results',
      optional: true,
    },
    results: {
      type: 'array',
      description: 'Outcome for each user',
      items: {
        type: 'object',
        properties: {
          userId: { type: 'string', description: 'User ID', optional: true },
          success: { type: 'boolean', description: 'Whether this user was sent to the trash' },
          error: { type: 'string', description: 'Why not', optional: true },
        },
      },
    },
    failedCount: {
      type: 'number',
      description: 'Users not sent to the trash, or null when Duo sent only a summary',
      optional: true,
    },
  },
}
