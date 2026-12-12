import { isRecordLike, toRecord } from '@sim/utils/object'
import type { IruDeviceParams, IruListDeviceAppsResponse } from '@/tools/iru/types'
import {
  IRU_AUTH_PARAMS,
  IRU_OAUTH,
  IRU_READ_RETRY,
  IRU_REDIRECT_POLICY,
  iruDevicePath,
  iruHeaders,
  iruUrl,
} from '@/tools/iru/utils'
import type { ToolConfig } from '@/tools/types'

export const iruListDeviceAppsTool: ToolConfig<IruDeviceParams, IruListDeviceAppsResponse> = {
  id: 'iru_list_device_apps',
  name: 'Iru List Device Apps',
  description:
    'List the apps installed on one Iru device. iPhone and iPad devices do not report preinstalled Apple apps.',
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
    url: (params) => iruUrl(params, iruDevicePath(params.deviceId, 'apps')),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response, params) => {
    const data = toRecord(await response.json())
    if (!Array.isArray(data.apps)) throw new Error('Iru returned an unexpected app list')
    return {
      success: true,
      output: {
        deviceId: params?.deviceId.trim() ?? '',
        apps: data.apps.filter(isRecordLike),
      },
    }
  },
  outputs: {
    deviceId: { type: 'string', description: 'Iru device ID' },
    apps: {
      type: 'array',
      description:
        'Installed apps. Fields differ by platform; Android apps report display_name, package_name, version_name, application_source, installer_package_name, and sha256_hash.',
      items: { type: 'json' },
    },
  },
}
