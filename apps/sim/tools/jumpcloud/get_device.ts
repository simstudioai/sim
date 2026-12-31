import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudDeviceResponse, JumpCloudGetDeviceParams } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_ID_PARAM,
  JUMPCLOUD_DEVICE_PROPERTIES,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudV1Url,
  mapJumpCloudDevice,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudGetDeviceTool: ToolConfig<JumpCloudGetDeviceParams, JumpCloudDeviceResponse> =
  {
    id: 'jumpcloud_get_device',
    name: 'JumpCloud Get Device',
    description:
      'Read a JumpCloud device (system) by ID: OS, serial number, agent check-in, primary user, and disk encryption status.',
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    oauth: JUMPCLOUD_OAUTH,
    params: {
      ...JUMPCLOUD_AUTH_PARAMS,
      deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
    },
    request: {
      url: (params) =>
        jumpcloudV1Url(params, `/systems/${safeUrlPathSegment(params.deviceId, 'deviceId')}`),
      method: 'GET',
      headers: jumpcloudHeaders,
      redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
      retry: JUMPCLOUD_READ_RETRY,
    },
    transformResponse: async (response) => ({
      success: true,
      output: { device: mapJumpCloudDevice(await response.json()) },
    }),
    outputs: {
      device: { type: 'json', description: 'The device', properties: JUMPCLOUD_DEVICE_PROPERTIES },
    },
  }
