import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  JumpCloudResendActivationEmailParams,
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

export const jumpcloudResendActivationEmailTool: ToolConfig<
  JumpCloudResendActivationEmailParams,
  JumpCloudUserActionResponse
> = {
  id: 'jumpcloud_resend_activation_email',
  name: 'JumpCloud Resend Activation Email',
  description:
    "Send a JumpCloud user's activation email again, to their own address or another one.",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.STANDARD_MESSAGE,
  oauth: JUMPCLOUD_OAUTH,
  params: {
    ...JUMPCLOUD_AUTH_PARAMS,
    userId: JUMPCLOUD_USER_ID_PARAM,
    emailAddress: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Send the activation email to this address instead of the user's own",
    },
  },
  request: {
    url: (params) =>
      jumpcloudV1Url(
        params,
        `/systemusers/${safeUrlPathSegment(params.userId, 'userId')}/reactivate`
      ),
    method: 'POST',
    headers: jumpcloudHeaders,
    body: (params) => {
      const emailAddress = params.emailAddress?.trim()
      return emailAddress ? { email: emailAddress } : {}
    },
    redirectPolicy: () => JUMPCLOUD_REDIRECT_POLICY,
  },
  transformResponse: jumpcloudUserActionResult,
  outputs: JUMPCLOUD_USER_ACTION_OUTPUTS,
}
