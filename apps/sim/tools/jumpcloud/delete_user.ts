import type { JumpCloudDeleteUserParams, JumpCloudUserResponse } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ID_PARAM,
  JUMPCLOUD_USER_PROPERTIES,
  jumpcloudConfirmParam,
  jumpcloudHeaders,
  jumpcloudV1Url,
  mapJumpCloudUser,
  requireJumpCloudConfirmation,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudDeleteUserTool: ToolConfig<JumpCloudDeleteUserParams, JumpCloudUserResponse> =
  {
    id: 'jumpcloud_delete_user',
    name: 'JumpCloud Delete User',
    description:
      'Permanently delete a JumpCloud user. To take access away and keep the account, use Suspend User instead.',
    version: '1.0.0',
    effect: 'write',
    oauth: JUMPCLOUD_OAUTH,
    params: {
      ...JUMPCLOUD_AUTH_PARAMS,
      userId: JUMPCLOUD_USER_ID_PARAM,
      confirmDeleteUser: jumpcloudConfirmParam('permanently delete this user'),
    },
    request: {
      url: (params) => {
        requireJumpCloudConfirmation(params.confirmDeleteUser, 'Confirm Delete User')
        return jumpcloudV1Url(params, `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}`)
      },
      method: 'DELETE',
      headers: jumpcloudHeaders,
      redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
      retry: { enabled: false },
    },
    transformResponse: async (response) => ({
      success: true,
      output: { user: mapJumpCloudUser(await response.json()) },
    }),
    outputs: {
      user: {
        type: 'json',
        description: 'The deleted user',
        properties: JUMPCLOUD_USER_PROPERTIES,
      },
    },
  }
