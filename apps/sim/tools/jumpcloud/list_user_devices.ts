import type { JumpCloudGraphListResponse, JumpCloudUserIdPageParams } from '@/tools/jumpcloud/types'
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

export const jumpcloudListUserDevicesTool: ToolConfig<
  JumpCloudUserIdPageParams,
  JumpCloudGraphListResponse
> = {
  id: 'jumpcloud_list_user_devices',
  name: 'JumpCloud List User Devices',
  description:
    'List the devices a JumpCloud user can sign in to, directly or through groups. Returns device IDs; read details with Get Device.',
  version: '1.0.0',
  effect: 'read',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'JumpCloud user ID, as returned by Search Users',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(params, `/users/${safeUrlPathSegment(params.userId, 'userId')}/systems`, {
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
