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

export const jumpcloudSuspendUserTool: ToolConfig<
  JumpCloudUserIdParams,
  JumpCloudUserActionResponse
> = {
  id: 'jumpcloud_suspend_user',
  name: 'JumpCloud Suspend User',
  description:
    'Set a JumpCloud user to SUSPENDED, the usual first offboarding step. Restore them with Update User and state ACTIVATED.',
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
      jumpcloudV1Url(
        params,
        `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}/state/suspend`
      ),
    method: 'POST',
    headers: jumpcloudHeaders,
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: jumpcloudUserActionResult,
  outputs: JUMPCLOUD_USER_ACTION_OUTPUTS,
}
