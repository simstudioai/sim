import type {
  JumpCloudDeviceIdPageParams,
  JumpCloudGraphListResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_GRAPH_LIST_OUTPUTS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudLimit,
  jumpcloudSkip,
  jumpcloudV2Url,
  readJumpCloudGraphList,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudListDeviceUsersTool: ToolConfig<
  JumpCloudDeviceIdPageParams,
  JumpCloudGraphListResponse
> = {
  id: 'jumpcloud_list_device_users',
  name: 'JumpCloud List Device Users',
  description:
    'List the JumpCloud users who can sign in to a device, directly or through groups. Returns user IDs; read details with Get User.',
  version: '1.0.0',
  effect: 'read',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'JumpCloud device (system) ID, as returned by Search Devices',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(params, `/systems/${safeUrlPathSegment(params.deviceId, 'deviceId')}/users`, {
        limit: jumpcloudLimit(params.limit),
        skip: jumpcloudSkip(params.skip),
      }),
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: readJumpCloudGraphList,
  outputs: JUMPCLOUD_GRAPH_LIST_OUTPUTS,
}
