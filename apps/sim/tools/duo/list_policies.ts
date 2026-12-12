import { DUO_POLICY_PROPERTIES, mapDuoPolicy } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListPoliciesParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListPoliciesTool: ToolConfig<DuoListPoliciesParams, ToolResponse> = {
  id: 'duo_list_policies',
  name: 'Duo List Policies',
  description: 'List every policy with its settings.',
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
    path: '/admin/v2/policies',
    query: duoPaging(params, 100),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { policies: items.map(mapDuoPolicy), nextOffset, totalObjects },
    }
  },
  outputs: {
    policies: {
      type: 'array',
      description: 'Policies',
      items: { type: 'object', properties: DUO_POLICY_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
