import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListDirectorySyncsParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoPage } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListDirectorySyncsTool: ToolConfig<DuoListDirectorySyncsParams, ToolResponse> = {
  id: 'duo_list_directory_syncs',
  name: 'Duo List Directory Syncs',
  description: 'List the external directories that sync users into Duo.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
  },
  request: duoRequest('GET', () => ({
    path: '/admin/v1/users/directorysync',
  })),
  transformResponse: async (response) => {
    const { items } = await readDuoPage(response)
    return {
      success: true,
      output: {
        directorySyncs: items.map((sync) => ({
          directoryKey: toStringOrNull(sync.directory_key),
          name: toStringOrNull(sync.name),
          type: toStringOrNull(sync.directory_type),
          paused: toBooleanOrNull(sync.paused),
          lastFullSyncResult: toStringOrNull(sync.last_full_sync_result),
          lastFullSyncTime: toStringOrNull(sync.last_full_sync_time),
        })),
      },
    }
  },
  outputs: {
    directorySyncs: {
      type: 'array',
      description: 'Directory syncs',
      items: {
        type: 'object',
        properties: {
          directoryKey: { type: 'string', description: 'Directory key', optional: true },
          name: { type: 'string', description: 'Name', optional: true },
          type: {
            type: 'string',
            description: 'activedirectory, azure, google, or openldap',
            optional: true,
          },
          paused: { type: 'boolean', description: 'Whether syncing is paused', optional: true },
          lastFullSyncResult: {
            type: 'string',
            description: 'completed or failed',
            optional: true,
          },
          lastFullSyncTime: { type: 'string', description: 'Last full sync time', optional: true },
        },
      },
    },
  },
}
