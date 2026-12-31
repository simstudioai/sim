import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudDeviceUserParams,
  JumpCloudDeviceUserResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_ID_PARAM,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ID_PARAM,
  jumpcloudHeaders,
  jumpcloudRequiredId,
  jumpcloudV2Url,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudRemoveUserFromDeviceTool: ToolConfig<
  JumpCloudDeviceUserParams,
  JumpCloudDeviceUserResponse
> = {
  id: 'jumpcloud_remove_user_from_device',
  name: 'JumpCloud Remove User from Device',
  description:
    'Unbind a user from a JumpCloud device. Only the direct binding is removed; a binding through a user group or device group stays.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
    userId: JUMPCLOUD_USER_ID_PARAM,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(
        params,
        `/systems/${safeUrlPathSegment(params.deviceId, 'deviceId')}/associations`
      ),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => ({
      op: 'remove',
      type: 'user',
      id: jumpcloudRequiredId(params.userId, 'User ID'),
    }),
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      deviceId: params?.deviceId.trim() ?? '',
      userId: params?.userId.trim() ?? '',
      success: true,
    },
  }),
  outputs: {
    deviceId: { type: 'string', description: 'The device' },
    userId: { type: 'string', description: 'The user' },
    success: { type: 'boolean', description: 'Whether JumpCloud removed the association' },
  },
}
