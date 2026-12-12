import { toRecord } from '@sim/utils/object'
import { requireDuoKey } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoBlockDevicesParams } from '@/tools/duo/types'
import { DUO_AUTH_PARAMS, DUO_OAUTH, duoRequiredList, readDuoResponse } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoBlockDevicesTool: ToolConfig<DuoBlockDevicesParams, ToolResponse> = {
  id: 'duo_block_devices',
  name: 'Duo Block Devices',
  description:
    'Block registered devices from every application whose policy requires device registration.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
    compkeys: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description: 'Array of device keys (compkey) from List Registered Devices',
    },
  },
  request: duoRequest('POST', (params) => ({
    path: '/admin/v1/registered_devices/blocked',
    body: {
      registered_device_key_list: JSON.stringify(duoRequiredList(params.compkeys, 'Device keys')),
    },
  })),
  transformResponse: async (response) => {
    const answer = await readDuoResponse(response)
    if (!Array.isArray(answer)) throw new Error('Duo returned an unexpected response')
    return {
      success: true,
      output: { blocked: answer.map((device) => requireDuoKey(toRecord(device), 'compkey')) },
    }
  },
  outputs: {
    blocked: {
      type: 'array',
      description: 'Keys of the devices blocked',
      items: { type: 'string' },
    },
  },
}
