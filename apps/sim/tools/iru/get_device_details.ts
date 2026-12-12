import { isRecordLike } from '@sim/utils/object'
import type { IruDeviceParams, IruGetDeviceDetailsResponse } from '@/tools/iru/types'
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

export const iruGetDeviceDetailsTool: ToolConfig<IruDeviceParams, IruGetDeviceDetailsResponse> = {
  id: 'iru_get_device_details',
  name: 'Iru Get Device Details',
  description:
    'Read the full inventory of one Iru device: hardware, MDM, FileVault, security, network, users, and more. Sections differ by platform.',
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
    url: (params) => iruUrl(params, iruDevicePath(params.deviceId, 'details')),
    method: 'GET',
    headers: iruHeaders,
    redirectPolicy: () => IRU_REDIRECT_POLICY,
    retry: IRU_READ_RETRY,
  },
  transformResponse: async (response, params) => {
    const data: unknown = await response.json()
    if (!isRecordLike(data)) throw new Error('Iru returned unexpected device details')
    return {
      success: true,
      output: { deviceId: params?.deviceId.trim() ?? '', details: data },
    }
  },
  outputs: {
    deviceId: { type: 'string', description: 'Iru device ID' },
    details: {
      type: 'json',
      description:
        'Device inventory by section. Apple devices report general, mdm, activation_lock, filevault, lost_mode, kandji_agent, hardware_overview, volumes, network, recovery_information, users, installed_profiles, apple_business_manager, security_information, cellular, and tags; Android and Windows devices report their own sections, such as general, hardware, management, security, and tags.',
    },
  },
}
