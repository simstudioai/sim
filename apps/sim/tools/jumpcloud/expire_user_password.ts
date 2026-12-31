import { ErrorExtractorId } from '@/tools/error-extractors'
import type { JumpCloudUserActionResponse, JumpCloudUserIdParams } from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ACTION_OUTPUTS,
  JUMPCLOUD_USER_ID_PARAM,
  jumpcloudHeaders,
  jumpcloudUserActionResult,
  jumpcloudV1Url,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudExpireUserPasswordTool: ToolConfig<
  JumpCloudUserIdParams,
  JumpCloudUserActionResponse
> = {
  id: 'jumpcloud_expire_user_password',
  name: 'JumpCloud Expire User Password',
  description:
    "Expire a JumpCloud user's password so they must set a new one at their next sign-in.",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    userId: JUMPCLOUD_USER_ID_PARAM,
  },
  request: {
    url: (params) =>
      jumpcloudV1Url(params, `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}/expire`),
    method: 'POST',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: jumpcloudUserActionResult,
  outputs: JUMPCLOUD_USER_ACTION_OUTPUTS,
}
