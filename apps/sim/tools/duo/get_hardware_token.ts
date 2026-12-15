import { DUO_HARDWARE_TOKEN_PROPERTIES, mapDuoHardwareToken } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetHardwareTokenParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetHardwareTokenTool: ToolConfig<DuoGetHardwareTokenParams, ToolResponse> = {
  id: 'duo_get_hardware_token',
  name: 'Duo Get Hardware Token',
  description: 'Get one hardware token with its users.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    tokenId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Hardware token ID',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v1/tokens/${safeUrlPathSegment(params.tokenId, 'tokenId')}`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { token: mapDuoHardwareToken(record) } }
  },
  outputs: {
    token: {
      type: 'object',
      description: 'The hardware token',
      properties: DUO_HARDWARE_TOKEN_PROPERTIES,
    },
  },
}
