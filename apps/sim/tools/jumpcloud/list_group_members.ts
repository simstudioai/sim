import type { JumpCloudGraphListResponse, JumpCloudGroupIdParams } from '@/tools/jumpcloud/types'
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

export const jumpcloudListGroupMembersTool: ToolConfig<
  JumpCloudGroupIdParams,
  JumpCloudGraphListResponse
> = {
  id: 'jumpcloud_list_group_members',
  name: 'JumpCloud List Group Members',
  description:
    'List the users who are members of a JumpCloud user group. Returns user IDs; read names with Get User.',
  version: '1.0.0',
  effect: 'read',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User group ID, as returned by List User Groups',
    },
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(
        params,
        `/usergroups/${safeUrlPathSegment(params.groupId, 'groupId')}/membership`,
        {
          limit: jumpcloudLimit(params.limit),
          skip: jumpcloudSkip(params.skip),
        }
      ),
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: readJumpCloudGraphList,
  outputs: JUMPCLOUD_GRAPH_LIST_OUTPUTS,
}
