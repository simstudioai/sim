import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudActivateUserParams,
  JumpCloudUserActionResponse,
} from '@/tools/jumpcloud/types'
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

export const jumpcloudActivateUserTool: ToolConfig<
  JumpCloudActivateUserParams,
  JumpCloudUserActionResponse
> = {
  id: 'jumpcloud_activate_user',
  name: 'JumpCloud Activate User',
  description:
    'Activate a STAGED JumpCloud user and, by default, email them a welcome or activation link. To restore a suspended user, use Update User with state ACTIVATED instead.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    userId: JUMPCLOUD_USER_ID_PARAM,
    sendEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'false to activate without sending an email. Omit or true to send it to the default address',
    },
    emailAddress: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Send the welcome or activation email to this address instead of the default',
    },
  },
  request: {
    url: (params) =>
      jumpcloudV1Url(
        params,
        `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}/state/activate`
      ),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => {
      const emailAddress = params.emailAddress?.trim()
      const sendEmail = String(params.sendEmail ?? '')
        .trim()
        .toLowerCase()
      if (sendEmail === 'false') {
        if (emailAddress) throw new Error('Leave the email address empty when not sending email')
        return { email: false }
      }
      if (emailAddress) return { email: emailAddress }
      if (sendEmail === 'true') return { email: true }
      if (sendEmail) throw new Error('Send email must be true or false')
      return {}
    },
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: jumpcloudUserActionResult,
  outputs: JUMPCLOUD_USER_ACTION_OUTPUTS,
}
