import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JamfGetMobileDeviceParams, JamfGetMobileDeviceResponse } from '@/tools/jamf/types'
import {
  jamfAuthParams,
  jamfId,
  jamfOAuth,
  jamfReadRequest,
  jamfUrl,
  readJamfRecord,
} from '@/tools/jamf/utils'
import type { ToolConfig } from '@/tools/types'

export const jamfGetMobileDeviceTool: ToolConfig<
  JamfGetMobileDeviceParams,
  JamfGetMobileDeviceResponse
> = {
  id: 'jamf_get_mobile_device',
  name: 'Jamf Get Mobile Device',
  description: 'Read the full record of one iPhone, iPad, Apple TV, or Vision Pro',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.JAMF_ERRORS,
  oauth: jamfOAuth,
  params: {
    ...jamfAuthParams,
    mobileDeviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Jamf Pro mobile device ID (a number)',
    },
  },
  request: {
    ...jamfReadRequest,
    method: 'GET',
    url: (params) =>
      jamfUrl(
        params.instanceUrl,
        'api',
        `/v2/mobile-devices/${jamfId(params.mobileDeviceId, 'Mobile device ID')}/detail`
      ),
  },
  transformResponse: async (response) => {
    return { success: true, output: { mobileDevice: await readJamfRecord(response) } }
  },
  outputs: {
    mobileDevice: {
      type: 'object',
      description: 'Mobile device record',
      properties: {
        id: { type: 'string', description: 'Jamf Pro mobile device ID' },
        managementId: { type: 'string', description: 'Management ID used for MDM commands' },
        name: { type: 'string', description: 'Device name' },
        serialNumber: { type: 'string', description: 'Serial number' },
        udid: { type: 'string', description: 'UDID' },
        osVersion: { type: 'string', description: 'OS version' },
        managed: { type: 'boolean', description: 'Whether Jamf Pro manages the device' },
        lastInventoryUpdateTimestamp: { type: 'string', description: 'Last inventory update' },
        location: { type: 'object', description: 'Assigned person and location', open: true },
      },
      open: true,
    },
  },
}
