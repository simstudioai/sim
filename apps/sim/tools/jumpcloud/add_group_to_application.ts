import type {
  JumpCloudApplicationGroupParams,
  JumpCloudApplicationGroupResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_APPLICATION_ID_PARAM,
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_GROUP_ID_PARAM,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  jumpcloudApplicationAccessUrl,
  jumpcloudHeaders,
  jumpcloudRequiredId,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'

export const jumpcloudAddGroupToApplicationTool: ToolConfig<
  JumpCloudApplicationGroupParams,
  JumpCloudApplicationGroupResponse
> = {
  id: 'jumpcloud_add_group_to_application',
  name: 'JumpCloud Add Group to Application',
  description: 'Give a user group access to a JumpCloud application.',
  version: '1.0.0',
  effect: 'write',
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    applicationId: JUMPCLOUD_APPLICATION_ID_PARAM,
    groupId: JUMPCLOUD_GROUP_ID_PARAM,
  },
  request: {
    url: jumpcloudApplicationAccessUrl,
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => ({
      op: 'add',
      type: 'user_group',
      id: jumpcloudRequiredId(params.groupId, 'Group ID'),
    }),
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: {
      applicationId: params?.applicationId ?? '',
      groupId: params?.groupId ?? '',
      success: true,
    },
  }),
  outputs: {
    applicationId: { type: 'string', description: 'The application' },
    groupId: { type: 'string', description: 'The user group' },
    success: { type: 'boolean', description: 'Whether JumpCloud accepted the change' },
  },
}
