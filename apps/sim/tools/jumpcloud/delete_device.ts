import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudDeviceResponse, JumpCloudGetDeviceParams } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_ID_PARAM,
  JUMPCLOUD_DEVICE_PROPERTIES,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudV1Url,
  mapJumpCloudDevice,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudDeleteDeviceTool: ToolConfig<
  JumpCloudGetDeviceParams,
  JumpCloudDeviceResponse
> = {
  id: 'jumpcloud_delete_device',
  name: 'JumpCloud Delete Device',
  description:
    'Delete a JumpCloud device (system) record. A connected device uninstalls the JumpCloud agent, which takes about a minute; a device that is not connected is only removed from JumpCloud. This does not erase the device.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
  },
  request: {
    url: (params) =>
      jumpcloudV1Url(params, `/systems/${safeUrlPathSegment(params.deviceId, 'deviceId')}`),
    method: 'DELETE',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { device: mapJumpCloudDevice(await response.json()) },
  }),
  outputs: {
    device: {
      type: 'json',
      description: 'The deleted device',
      properties: JUMPCLOUD_DEVICE_PROPERTIES,
    },
  },
}
