import { DUO_GROUP_PROPERTIES, DUO_PAGE_OUTPUTS, mapDuoGroup } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListGroupsParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoPaging, readDuoPage } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListGroupsTool: ToolConfig<DuoListGroupsParams, ToolResponse> = {
  id: 'duo_list_groups',
  name: 'Duo List Groups',
  description: 'List Duo groups.',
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
      description: 'Records per page, 1 to 100 (default: 100)',
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Offset to start from, taken from nextOffset of the previous page',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: '/admin/v1/groups',
    query: duoPaging(params, 100),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { groups: items.map(mapDuoGroup), nextOffset, totalObjects },
    }
  },
  outputs: {
    groups: {
      type: 'array',
      description: 'Groups',
      items: { type: 'object', properties: DUO_GROUP_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
