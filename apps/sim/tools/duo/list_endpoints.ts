import { DUO_ENDPOINT_PROPERTIES, mapDuoEndpoint } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListEndpointsParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListEndpointsTool: ToolConfig<DuoListEndpointsParams, ToolResponse> = {
  id: 'duo_list_endpoints',
  name: 'Duo List Endpoints',
  description:
    'List the computers and phones that have accessed Duo-protected applications, with their health. Needs Duo Advantage or Premier.',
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
    path: '/admin/v1/endpoints',
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { endpoints: items.map(mapDuoEndpoint), nextOffset, totalObjects },
    }
  },
  outputs: {
    endpoints: {
      type: 'array',
      description: 'Endpoints',
      items: { type: 'object', properties: DUO_ENDPOINT_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
