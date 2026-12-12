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
  jumpcloudHeaders,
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
      const until = params.exclusionUntil?.trim()
      const hasDays =
        params.exclusionDays !== undefined &&
        params.exclusionDays !== null &&
        String(params.exclusionDays) !== ''
      if (until && hasDays) throw new Error('Give either grace days or an end date, not both')
      if (hasDays) {
        const days = Number(params.exclusionDays)
        if (!Number.isInteger(days) || days < 1) {
          throw new Error('Grace days must be a whole number of at least 1')
        }
        return { exclusion: true, exclusionDays: days }
      }
      if (until) {
        if (Number.isNaN(Date.parse(until))) {
          throw new Error('Grace end date must be an ISO 8601 date-time')
        }
        return { exclusion: true, exclusionUntil: until }
      }
      return {}
    },
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: async (_response, params) => ({
    success: true,
    output: { userId: params?.userId ?? '', success: true },
  }),
  outputs: JUMPCLOUD_USER_ACTION_OUTPUTS,
}
