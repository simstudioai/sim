import { DUO_PHONE_PROPERTIES, mapDuoPhone } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoGetPhoneParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoGetPhoneTool: ToolConfig<DuoGetPhoneParams, ToolResponse> = {
  id: 'duo_get_phone',
  name: 'Duo Get Phone',
  description: 'Get one phone, with the users it belongs to.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    phoneId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Duo phone ID, starting with DP',
    },
  },
  request: duoRequest('GET', (params) => ({
    path: `/admin/v1/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}`,
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    return { success: true, output: { phone: mapDuoPhone(record) } }
  },
  outputs: {
    phone: {
      type: 'object',
      description: 'The phone',
      properties: DUO_PHONE_PROPERTIES,
    },
  },
}
