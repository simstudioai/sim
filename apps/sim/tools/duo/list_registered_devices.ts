import { DUO_REGISTERED_DEVICE_PROPERTIES, mapDuoRegisteredDevice } from '@/tools/duo/records'
import { duoRequest } from '@/tools/duo/request'
import type { DuoListRegisteredDevicesParams } from '@/tools/duo/types'
import {
  DUO_AUTH_PARAMS,
  DUO_OAUTH,
  DUO_PAGE_OUTPUTS,
  duoPaging,
  readDuoPage,
} from '@/tools/duo/utils'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { ToolConfig, ToolResponse } from '@/tools/types'

export const duoListRegisteredDevicesTool: ToolConfig<
  DuoListRegisteredDevicesParams,
  ToolResponse
> = {
  id: 'duo_list_registered_devices',
  name: 'Duo List Registered Devices',
  description: 'List computers registered through Duo Desktop.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.DUO_ERRORS,
  oauth: DUO_OAUTH,
  params: {
    ...DUO_AUTH_PARAMS,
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
    path: '/admin/v1/registered_devices',
    query: duoPaging(params, 500),
  })),
  transformResponse: async (response) => {
    const { items, nextOffset, totalObjects } = await readDuoPage(response)
    return {
      success: true,
      output: { registeredDevices: items.map(mapDuoRegisteredDevice), nextOffset, totalObjects },
    }
  },
  outputs: {
    registeredDevices: {
      type: 'array',
      description: 'Registered devices',
      items: { type: 'object', properties: DUO_REGISTERED_DEVICE_PROPERTIES },
    },
    ...DUO_PAGE_OUTPUTS,
  },
}
