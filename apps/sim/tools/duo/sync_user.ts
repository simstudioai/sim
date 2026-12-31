import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import { DUO_USER_PROPERTIES, mapDuoUser } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoSyncUserParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoText, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoSyncUserTool: ToolConfig<DuoSyncUserParams, ToolResponse> = {
  id: 'duo_sync_user',
  name: 'Duo Sync User',
  description:
    'Sync one user from an external directory now, which can create, update, or mark them for deletion.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    directoryKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Directory key from List Directory Syncs',
    },
    username: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Username in the source directory',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/users/directorysync/${safeUrlPathSegment(params.directoryKey, 'directoryKey')}/syncuser`,
    body: { username: duoText(params.username, 'Username') },
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    if (!isRecordLike(record.user)) throw new Error('Duo returned an unexpected response')
    return {
      success: true,
      output: { message: toStringOrNull(record.message), user: mapDuoUser(record.user) },
    }
  },
  outputs: {
    message: { type: 'string', description: 'Summary from Duo', nullable: true },
    user: {
      type: 'object',
      description: 'The user',
      properties: DUO_USER_PROPERTIES,
    },
  },
}
