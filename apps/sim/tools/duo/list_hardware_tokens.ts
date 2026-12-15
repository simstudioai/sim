import {
  DUO_HARDWARE_TOKEN_PROPERTIES,
  DUO_PAGE_OUTPUTS,
  mapDuoHardwareToken,
} from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListHardwareTokensParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  duoPaging,
  duoTokenLookup,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListHardwareTokensTool: ToolConfig<DuoListHardwareTokensParams, ToolResponse> = {
  id: 'duo_list_hardware_tokens',
  name: 'Duo List Hardware Tokens',
  description: 'List hardware tokens, or find one by type and serial number.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    tokenType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'h6, h8, yk, or d1. Give it with the serial number to find one token',
    },
    serial: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Serial number. Give it with the token type to find one token',
    },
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
    path: '/admin/v1/tokens',
    query: { ...duoTokenLookup(params), ...duoPaging(params, 500) },
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { tokens: items.map(mapDuoHardwareToken), nextOffset, totalObjects },
    }
  },
  outputs: {
    tokens: {
      type: 'array',
      description: 'Hardware tokens',
      items: { type: 'object', properties: DUO_HARDWARE_TOKEN_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
