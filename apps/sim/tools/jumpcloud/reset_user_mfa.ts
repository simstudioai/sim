import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudResetUserMfaParams,
  JumpCloudUserActionResponse,
} from '@/tools/jumpcloud/types'
import {
  JUMPCLOUD_AUTH_PARAMS,
  JUMPCLOUD_OAUTH,
  JUMPCLOUD_REDIRECT_POLICY,
  JUMPCLOUD_USER_ACTION_OUTPUTS,
  JUMPCLOUD_USER_ID_PARAM,
  jumpcloudDateTime,
  jumpcloudHeaders,
  jumpcloudInteger,
  jumpcloudUserActionResult,
  jumpcloudV1Url,
} from '@/tools/jumpcloud/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const jumpcloudResetUserMfaTool: ToolConfig<
  JumpCloudResetUserMfaParams,
  JumpCloudUserActionResponse
> = {
  id: 'jumpcloud_reset_user_mfa',
  name: 'JumpCloud Reset User MFA',
  description:
    "Reset a JumpCloud user's TOTP key and start a new MFA enrollment; they set MFA up again at their next sign-in. Give a grace period (days or an end date) or the user may be locked out of MFA-protected resources until they enroll.",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    userId: JUMPCLOUD_USER_ID_PARAM,
    exclusionDays: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Days the user may sign in without MFA while they re-enroll (1 or more)',
    },
    exclusionUntil: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'End of the grace period as an ISO 8601 date-time, such as 2026-01-31T00:00:00Z. Use instead of days',
    },
  },
  request: {
    url: (params) =>
      jumpcloudV1Url(
        params,
        `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}/resetmfa`
      ),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => {
      const exclusionDays = jumpcloudInteger(params.exclusionDays, 'Grace days', 1)
      const exclusionUntil = jumpcloudDateTime(params.exclusionUntil, 'Grace end date')
      if (exclusionDays && exclusionUntil) {
        throw new Error('Give either grace days or an end date, not both')
      }
      if (exclusionDays) return { exclusion: true, exclusionDays }
      if (exclusionUntil) return { exclusion: true, exclusionUntil }
      return {}
    },
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: jumpcloudUserActionResult,
  outputs: JUMPCLOUD_USER_ACTION_OUTPUTS,
}
