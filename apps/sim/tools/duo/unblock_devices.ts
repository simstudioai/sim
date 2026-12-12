import { duoRequest } from '@/tools/duo/request'
import type { DuoUnblockDevicesParams } from '@/tools/duo/types'
import { assertDuoSuccess, DUO_AUTH_PARAMS, DUO_OAUTH, duoRequiredList } from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoUnblockDevicesTool: ToolConfig<DuoUnblockDevicesParams, ToolResponse> = {
  id: 'duo_unblock_devices',
  name: 'Duo Unblock Devices',
  description: 'Unblock registered devices. They keep their registration.',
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
  request: duoRequest('DELETE', (params) => ({
    path: '/admin/v1/registered_devices/blocked',
    query: {
      registered_device_key_list: JSON.stringify(duoRequiredList(params.compkeys, 'Device keys')),
    },
  })),
  transformResponse: async (response) => {
    await assertDuoSuccess(response)
    return { success: true, output: { unblocked: true } }
  },
  outputs: {
    unblocked: { type: 'boolean', description: 'Whether the devices were unblocked' },
  },
}
