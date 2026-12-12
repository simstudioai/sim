import { DUO_ADMIN_PROPERTIES, mapDuoAdmin } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListAdminsParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListAdminsTool: ToolConfig<DuoListAdminsParams, ToolResponse> = {
  id: 'duo_list_admins',
  name: 'Duo List Administrators',
  description: 'List Duo administrators. Activation links are never returned.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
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
    path: '/admin/v1/admins',
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { admins: items.map(mapDuoAdmin), nextOffset, totalObjects },
    }
  },
  outputs: {
    admins: {
      type: 'array',
      description: 'Administrators',
      items: { type: 'object', properties: DUO_ADMIN_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
