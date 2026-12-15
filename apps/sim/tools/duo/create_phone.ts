import { DUO_PHONE_PROPERTIES, mapDuoPhone } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoCreatePhoneParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoFields, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoCreatePhoneTool: ToolConfig<DuoCreatePhoneParams, ToolResponse> = {
  id: 'duo_create_phone',
  name: 'Duo Create Phone',
  description: 'Create a phone. Add it to a user with Add Phone to User.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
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
    path: '/admin/v1/phones',
    body: duoFields({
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
