import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudGraphListResponse,
  JumpCloudGroupIdPageParams,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_GRAPH_LIST_OUTPUTS,
  JUMPCLOUD_GROUP_ID_PARAM,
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

export const jumpcloudListGroupMembersTool: ToolConfig<
  JumpCloudGroupIdPageParams,
  JumpCloudGraphListResponse
> = {
  id: 'jumpcloud_list_group_members',
  name: 'JumpCloud List Group Members',
  description:
    'List the users who are members of a JumpCloud user group. Returns user IDs; read names with Get User.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    groupId: JUMPCLOUD_GROUP_ID_PARAM,
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(
        params,
        `/usergroups/${safeUrlPathSegment(params.groupId, 'groupId')}/membership`,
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
