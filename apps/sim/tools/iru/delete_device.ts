import type { IruDeleteDeviceParams, IruDeviceActionResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_DEVICE_ID_PARAM,
  IRU_OAUTH,
  IRU_REDIRECT_POLICY,
  iruConfirmParam,
  iruDevicePath,
  iruHeaders,
  iruUrl,
  requireIruConfirmation,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

export const iruDeleteDeviceTool: ToolConfig<IruDeleteDeviceParams, IruDeviceActionResponse> = {
  id: 'iru_delete_device',
  name: 'Iru Delete Device',
  description:
    'Delete one device record from Iru and unenroll the device after a person confirms it. Its history and stored secrets, such as the FileVault recovery key, are lost for good. This does not erase the device.',
  version: '1.0.0',
  effect: 'write',
  oauth: IRU_OAUTH,
  params: {
    ...IRU_AUTH_PARAMS,
    ...IRU_DEVICE_ID_PARAM,
    confirmDelete: iruConfirmParam(
      'Explicit confirmation to unenroll this device and permanently delete its Iru record, history, FileVault recovery key, and lock PIN. This cannot be undone'
    ),
  },
  request: {
    url: (params) => {
      requireIruConfirmation(params.confirmDelete, 'delete this device')
      return iruUrl(params, iruDevicePath(params.deviceId))
    },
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
