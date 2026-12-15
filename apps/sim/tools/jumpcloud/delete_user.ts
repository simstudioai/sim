import { toBooleanFromInput } from '@sim/utils/coerce'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudDeleteUserParams, JumpCloudUserResponse } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ID_PARAM,
  JUMPCLOUD_USER_PROPERTIES,
  jumpcloudHeaders,
  jumpcloudV1Url,
  mapJumpCloudUser,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudDeleteUserTool: ToolConfig<JumpCloudDeleteUserParams, JumpCloudUserResponse> =
  {
    id: 'jumpcloud_delete_user',
    name: 'JumpCloud Delete User',
    description:
      'Permanently delete a JumpCloud user. To take access away and keep the account, use Suspend User instead. With Clear Manager on Reports on, the Manager field of every user who reports to this user is cleared first.',
    version: '1.0.0',
    effect: 'write',
    errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
    oauth: JUMPCLOUD_OAUTH,
    params: {
      ...JUMPCLOUD_AUTH_PARAMS,
      userId: JUMPCLOUD_USER_ID_PARAM,
      cascadeManager: {
        type: 'boolean',
        required: false,
        visibility: 'user-or-llm',
        description:
          'Clear the Manager field on every user who reports to this user, then delete the user',
      },
    },
    request: {
      url: (params) =>
        jumpcloudV1Url(params, `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}`, {
          cascade_manager: toBooleanFromInput(params.cascadeManager) ? 'null' : undefined,
        }),
      method: 'DELETE',
      headers: jumpcloudHeaders,
      redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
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
