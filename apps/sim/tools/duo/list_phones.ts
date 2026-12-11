import { duoRequest } from '@/tools/duo/request'
import type { DuoListPhonesParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  DUO_PHONE_PROPERTIES,
  duoPaging,
  mapDuoPhone,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoListPhonesTool: ToolConfig<DuoListPhonesParams, ToolResponse> = {
  id: 'duo_list_phones',
  name: 'Duo List Phones',
  description: "List phones: one user's, the one with a number, or all of them.",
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
      description: 'Duo user ID, to list only their phones',
    },
    number: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Phone number in E.164 format, to find one phone. Ignored when a user ID is given',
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
      ? `/admin/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/phones`
      : '/admin/v1/phones',
    query: {
      number: params.userId?.trim() ? undefined : params.number,
      ...duoPaging(params, 500),
    },
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { phones: items.map(mapDuoPhone), nextOffset, totalObjects },
    }
  },
  outputs: {
    phones: {
      type: 'array',
      description: 'Phones',
      items: { type: 'object', properties: DUO_PHONE_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
