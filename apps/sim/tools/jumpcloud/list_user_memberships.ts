import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudGraphListResponse, JumpCloudUserIdPageParams } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_GRAPH_LIST_OUTPUTS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_PAGE_PARAMS,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ID_PARAM,
  jumpcloudHeaders,
  jumpcloudPageQuery,
  jumpcloudV2Url,
  readJumpCloudGraphList,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudListUserMembershipsTool: ToolConfig<
  JumpCloudUserIdPageParams,
  JumpCloudGraphListResponse
> = {
  id: 'jumpcloud_list_user_memberships',
  name: 'JumpCloud List User Memberships',
  description:
    'List the user groups a JumpCloud user is a member of. Returns group IDs; find names with List User Groups.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    userId: JUMPCLOUD_USER_ID_PARAM,
    ...JUMPCLOUD_PAGE_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(
        params,
        `/users/${safeUrlPathSegment(params.userId, 'userId')}/memberof`,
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
