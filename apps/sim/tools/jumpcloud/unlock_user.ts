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

export const jumpcloudUnlockUserTool: ToolConfig<
  JumpCloudUserIdParams,
  JumpCloudUserActionResponse
> = {
  id: 'jumpcloud_unlock_user',
  name: 'JumpCloud Unlock User',
  description:
    'Unlock a JumpCloud user whose account was locked after too many failed sign-in attempts.',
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
      jumpcloudV1Url(params, `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}/unlock`),
    method: 'POST',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: jumpcloudUserActionResult,
  outputs: JUMPCLOUD_USER_ACTION_OUTPUTS,
}
