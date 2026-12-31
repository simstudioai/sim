import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { duoRequest } from '@/tools/duo/request'
import type { DuoPreauthParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoFields, duoPerson, readDuoRecord } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoPreauthTool: ToolConfig<DuoPreauthParams, ToolResponse> = {
  id: 'duo_preauth',
  name: 'Duo Check Sign-In',
  description:
    'Check whether Duo would ask a person to confirm, let them straight in, refuse, or make them enroll, and list the devices they could use. Does not prompt them. Needs an Auth API credential.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    username: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Duo username or alias of the person. Provide this or userId',
    },
    userId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Duo user ID of the person. Provide this or username',
    },
    ipAddress: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "The person's IP address, for policies based on network or location",
    },
  },
  request: duoRequest('POST', (params) => ({
    path: '/auth/v2/preauth',
    body: {
      ...duoPerson(params),
      ...duoFields({ ipaddr: params.ipAddress }),
      client_supports_verified_push: '1',
    },
  })),
  transformResponse: async (response) => {
    const record = await readDuoRecord(response)
    if (typeof record.result !== 'string') throw new Error('Duo returned an unexpected response')
    return {
      success: true,
      output: {
        result: record.result,
        statusMessage: toStringOrNull(record.status_msg),
        devices: toArray(record.devices).map((entry) => {
          const device = toRecord(entry)
          return {
            device: toStringOrNull(device.device),
            type: toStringOrNull(device.type),
            displayName: toStringOrNull(device.display_name),
            name: toStringOrNull(device.name),
            number: toStringOrNull(device.number),
            capabilities: toArray<string>(device.capabilities),
          }
        }),
        enrollmentLinkSecret: toStringOrNull(record.enroll_portal_url),
      },
    }
  },
  outputs: {
    result: {
      type: 'string',
      description:
        'auth (Duo would ask them), allow (signs in without being asked), deny, or enroll',
    },
    statusMessage: { type: 'string', description: 'Readable detail from Duo', nullable: true },
    devices: {
      type: 'array',
      description: 'Devices the person can use, when the result is auth',
      items: {
        type: 'object',
        properties: {
          device: { type: 'string', description: 'Device ID', nullable: true },
          type: { type: 'string', description: 'phone or token', nullable: true },
          displayName: { type: 'string', description: 'Name to show', nullable: true },
          name: { type: 'string', description: 'Label', nullable: true },
          number: { type: 'string', description: 'Number with most digits hidden', nullable: true },
          capabilities: {
            type: 'array',
            description: 'What it can do: auto, push, sms, phone, mobile_otp',
            items: { type: 'string' },
          },
        },
      },
    },
    enrollmentLinkSecret: {
      type: 'string',
      description:
        'Link to enroll, valid for five minutes, when the result is enroll. Anyone with it can enroll as this person',
      nullable: true,
    },
  },
}
