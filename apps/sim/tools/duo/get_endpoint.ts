import { DUO_ENDPOINT_PROPERTIES, mapDuoEndpoint } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetEndpointParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetEndpointTool: ToolConfig<DuoGetEndpointParams, ToolResponse> = {
  id: 'duo_get_endpoint',
  name: 'Duo Get Endpoint',
  description: 'Get one endpoint and its health. Needs Duo Advantage or Premier.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    epkey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Endpoint key, from List Endpoints or an authentication log',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v1/endpoints/${safeUrlPathSegment(params.epkey, 'epkey')}`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { endpoint: mapDuoEndpoint(record) } }
  },
  outputs: {
    endpoint: {
      type: 'object',
      description: 'The endpoint',
      properties: DUO_ENDPOINT_PROPERTIES,
    },
  },
}
