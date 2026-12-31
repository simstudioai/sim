import { ErrorExtractorId } from '@/tools/error-extractors'
import type { IruDeviceActionResponse, IruDeviceParams } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_OAUTH,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

export const iruDeleteDeviceTool: ToolConfig<IruDeviceParams, IruDeviceActionResponse> = {
  id: 'iru_delete_device',
  name: 'Iru Delete Device',
  description:
    'Delete one device record from Iru and unenroll the device from MDM. On a Mac or Windows device, the Iru agent uninstalls itself at its next check-in. This does not erase the device.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.IRU_ERRORS,
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    ...IRU_DEVICE_ID_PARAM,
  },
  request: {
    url: (params) => iruUrl(params, iruDevicePath(params.deviceId)),
    method: 'DELETE',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: { enabled: false },
  },
  transformResponse: async () => ({ success: true, output: { accepted: true } }),
  outputs: {
    accepted: {
      type: 'boolean',
      description: 'Iru deleted the record; the device removes management when it next checks in',
    },
  },
}
