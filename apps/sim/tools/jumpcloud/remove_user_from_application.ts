import type {
  JumpCloudApplicationUserParams,
  JumpCloudApplicationUserResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_APPLICATION_ID_PARAM,
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ID_PARAM,
  jumpcloudApplicationAccessUrl,
  jumpcloudHeaders,
  jumpcloudRequiredId,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

export const jumpcloudRemoveUserFromApplicationTool: ToolConfig<
  JumpCloudApplicationUserParams,
  JumpCloudApplicationUserResponse
> = {
  id: 'jumpcloud_remove_user_from_application',
  name: 'JumpCloud Remove User from Application',
  description:
    "Remove a single user's direct access to a JumpCloud application. Access the user gets another way stays.",
  version: '1.0.0',
  effect: 'write',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    applicationId: JUMPCLOUD_APPLICATION_ID_PARAM,
    userId: JUMPCLOUD_USER_ID_PARAM,
  },
  request: {
    url: jumpcloudApplicationAccessUrl,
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
      applicationId: params?.applicationId ?? '',
      userId: params?.userId ?? '',
      success: true,
    },
  }),
  outputs: {
    applicationId: { type: 'string', description: 'The application' },
    userId: { type: 'string', description: 'The user' },
    success: { type: 'boolean', description: 'Whether JumpCloud accepted the change' },
  },
}
