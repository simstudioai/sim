import type { IruDeviceParams, IruGetDeviceResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_PROPERTIES,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
  mapIruDevice,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

export const iruGetDeviceTool: ToolConfig<IruDeviceParams, IruGetDeviceResponse> = {
  id: 'iru_get_device',
  name: 'Iru Get Device',
  description: 'Read the summary record of one Iru device: model, OS, user, blueprint, and tags.',
  version: '1.0.0',
  effect: 'read',
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    deviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Iru device ID, as returned by List Devices',
    },
  },
  request: {
    url: (params) => iruUrl(params, iruDevicePath(params.deviceId)),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { device: mapIruDevice(await response.json()) },
  }),
  outputs: {
    device: { type: 'json', description: 'Device record', properties: IRU_DEVICE_PROPERTIES },
  },
}
