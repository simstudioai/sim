import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudUserIdParams, JumpCloudUserResponse } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_READ_RETRY,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ID_PARAM,
  JUMPCLOUD_USER_PROPERTIES,
  jumpcloudHeaders,
  jumpcloudV1Url,
  mapJumpCloudUser,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudGetUserTool: ToolConfig<JumpCloudUserIdParams, JumpCloudUserResponse> = {
  id: 'jumpcloud_get_user',
  name: 'JumpCloud Get User',
  description: 'Read a JumpCloud user by ID, including state, lock, password and MFA status.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    userId: JUMPCLOUD_USER_ID_PARAM,
  },
  request: {
    url: (params) =>
      jumpcloudV1Url(params, `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}`),
    method: 'GET',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
    retry: JUMPCLOUD_READ_RETRY,
  },
  transformResponse: async (response) => ({
    success: true,
    output: { user: mapJumpCloudUser(await response.json()) },
  }),
  outputs: {
    user: { type: 'json', description: 'The user', properties: JUMPCLOUD_USER_PROPERTIES },
  },
}
