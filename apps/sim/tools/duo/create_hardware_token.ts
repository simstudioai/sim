import { DUO_HARDWARE_TOKEN_PROPERTIES, mapDuoHardwareToken } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoCreateHardwareTokenParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  duoFields,
  duoInteger,
  duoOptionalText,
  readDuoRecord,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoCreateHardwareTokenTool: ToolConfig<DuoCreateHardwareTokenParams, ToolResponse> = {
  id: 'duo_create_hardware_token',
  name: 'Duo Create Hardware Token',
  description:
    'Import an OTP hardware token. HOTP tokens need their secret; YubiKeys need their private ID and AES key.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    tokenType: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'h6 (HOTP-6), h8 (HOTP-8), or yk (YubiKey AES)',
    },
    serial: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Serial number, up to 128 characters',
    },
    hotpSecret: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'HOTP secret, for h6 and h8 tokens',
    },
    counter: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Starting HOTP counter, for h6 and h8 tokens (default: 0)',
    },
    privateIdSecret: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '12-character hex private ID, for YubiKeys',
    },
    aesKeySecret: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: '32-character hex AES key, for YubiKeys',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: '/admin/v1/tokens',
    body: duoFields({
      type: duoOptionalText(params.tokenType),
      serial: duoOptionalText(params.serial),
      secret: params.hotpSecret,
      counter: duoInteger(params.counter, 'Counter', { min: 0 })?.toString(),
      private_id: params.privateIdSecret,
      aes_key: params.aesKeySecret,
    }),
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
