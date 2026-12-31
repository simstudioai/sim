import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudDeviceIdPageParams,
  JumpCloudGraphListResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_DEVICE_ID_PARAM,
  JUMPCLOUD_GRAPH_LIST_OUTPUTS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudPageQuery,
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
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    deviceId: JUMPCLOUD_DEVICE_ID_PARAM,
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(
        params,
        `/systems/${safeUrlPathSegment(params.deviceId, 'deviceId')}/users`,
        jumpcloudPageQuery(params)
      ),
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: readJumpCloudGraphList,
  outputs: JUMPCLOUD_GRAPH_LIST_OUTPUTS,
}
