import { DUO_ADMIN_PROPERTIES, mapDuoAdmin } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetAdminParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetAdminTool: ToolConfig<DuoGetAdminParams, ToolResponse> = {
  id: 'duo_get_admin',
  name: 'Duo Get Administrator',
  description: 'Get one Duo administrator. Activation links are never returned.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    adminId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Administrator ID',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v1/admins/${safeUrlPathSegment(params.adminId, 'adminId')}`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { admin: mapDuoAdmin(record) } }
  },
  outputs: {
    admin: {
      type: 'object',
      description: 'The administrator',
      properties: DUO_ADMIN_PROPERTIES,
    },
  },
}
