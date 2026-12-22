import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudGroupMemberParams,
  JumpCloudGroupMemberResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_GROUP_MEMBER_OUTPUTS,
  JUMPCLOUD_GROUP_MEMBER_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudHeaders,
  jumpcloudRequiredId,
  jumpcloudV2Url,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudRemoveUserFromGroupTool: ToolConfig<
  JumpCloudGroupMemberParams,
  JumpCloudGroupMemberResponse
> = {
  id: 'jumpcloud_remove_user_from_group',
  name: 'JumpCloud Remove User from Group',
  description:
    'Remove a JumpCloud user from a user group, taking away the access bound to that group. Access the user gets another way stays.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    ...JUMPCLOUD_GROUP_MEMBER_PARAMS,
  },
  request: {
    url: (params) =>
      jumpcloudV2Url(
        params,
        `/usergroups/${safeUrlPathSegment(params.groupId, 'groupId')}/members`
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
      groupId: params?.groupId.trim() ?? '',
      userId: params?.userId.trim() ?? '',
      success: true,
    },
  }),
  outputs: JUMPCLOUD_GROUP_MEMBER_OUTPUTS,
}
