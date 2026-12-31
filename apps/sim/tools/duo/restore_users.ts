import { duoRequest } from '@/tools/duo/request'
import type { DuoRestoreUsersParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoList, readDuoString } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoRestoreUsersTool: ToolConfig<DuoRestoreUsersParams, ToolResponse> = {
  id: 'duo_restore_users',
  name: 'Duo Restore Users',
  description:
    'Restore up to 100 users from the trash. If one fails, none are restored. They stay disabled until Update User makes them active.',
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
    path: '/admin/v1/users/bulk_restore',
    body: { user_id_list: JSON.stringify(duoList(params.userIds, 'user IDs', 100)) },
  })),
  transformResponse: async (response) => {
    return { success: true, output: { message: await readDuoString(response) } }
  },
  outputs: {
    message: { type: 'string', description: 'Summary from Duo' },
  },
}
