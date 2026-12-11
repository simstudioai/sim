import { duoRequest } from '@/tools/duo/request'
import type { DuoListBypassCodesParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_BYPASS_CODE_PROPERTIES,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  mapDuoBypassCode,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoListBypassCodesTool: ToolConfig<DuoListBypassCodesParams, ToolResponse> = {
  id: 'duo_list_bypass_codes',
  name: 'Duo List Bypass Codes',
  description:
    'List when bypass codes were made and expire, for one user or everyone. Never returns the codes themselves.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Duo user ID. Leave blank for every user',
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
    path: params.userId?.trim()
      ? `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/bypass_codes`
      : '/admin/v1/bypass_codes',
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { bypassCodes: items.map(mapDuoBypassCode), nextOffset, totalObjects },
    }
  },
  outputs: {
    bypassCodes: {
      type: 'array',
      description: 'Bypass code details, without the codes',
      items: { type: 'object', properties: DUO_BYPASS_CODE_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
