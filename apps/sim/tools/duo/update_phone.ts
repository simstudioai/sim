import { DUO_PHONE_PROPERTIES, mapDuoPhone } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoUpdatePhoneParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoChanges, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const duoUpdatePhoneTool: ToolConfig<DuoUpdatePhoneParams, ToolResponse> = {
  id: 'duo_update_phone',
  name: 'Duo Update Phone',
  description: 'Change a phone. Fields left blank keep their value.',
  version: '1.0.0',
  effect: 'write',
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
    number: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Phone number in E.164 format, such as +17345551212. Without a plus sign Duo assumes the US',
    },
    name: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Label for the phone',
    },
    extension: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Extension',
    },
    phoneType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'unknown, mobile, or landline',
    },
    platform: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Phone platform, such as Apple iOS, Google Android, or Generic Smartphone',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: `/admin/v1/phones/${safeUrlPathSegment(params.phoneId, 'phoneId')}`,
    body: duoChanges({
      number: params.number,
      name: params.name,
      extension: params.extension,
      type: params.phoneType,
      platform: params.platform,
    }),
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
