import { createLogger } from '@sim/logger'
import { validateOktaDomain } from '@/lib/core/security/input-validation'
import type { OktaReactivateUserParams, OktaReactivateUserResponse } from '@/tools/okta/types'
import { isOktaFlagEnabled, oktaHeaders, throwOktaError } from '@/tools/okta/utils'
import { OKTA_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('OktaReactivateUser')

export const oktaReactivateUserTool: ToolConfig<
  OktaReactivateUserParams,
  OktaReactivateUserResponse
> = {
  id: 'okta_reactivate_user',
  name: 'Reactivate User in Okta',
  description:
    'Restart the activation flow for a user who never finished activating. Only works on users with PROVISIONED or RECOVERY status. Returns an activation link when the email is not sent.',
  version: '1.0.0',
  effect: 'write',
  oauth: OKTA_CREDENTIAL_OAUTH,

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Okta API token for authentication',
    },
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Okta domain (e.g., dev-123456.okta.com)',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID or login to reactivate',
    },
    sendEmail: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Send the activation email to the user (default: false)',
    },
  },

  request: {
    url: (params) => {
      const domain = validateOktaDomain(params.domain)
      const sendEmail = isOktaFlagEnabled(params.sendEmail)
      return `https://${domain}/api/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/lifecycle/reactivate?sendEmail=${sendEmail}`
    },
    method: 'POST',
    headers: (params) => oktaHeaders(params.apiKey),
  },

  transformResponse: async (response: Response, params) => {
    if (!response.ok) {
      await throwOktaError(response, logger, 'Failed to reactivate user in Okta')
    }

    let activationUrl: string | null = null
    let activationToken: string | null = null
    try {
      const data = await response.json()
      activationUrl = data.activationUrl ?? null
      activationToken = data.activationToken ?? null
    } catch {
      // empty body when sendEmail=true
    }

    return {
      success: true,
      output: {
        userId: params?.userId ?? '',
        reactivated: true,
        activationUrl,
        activationToken,
        success: true,
      },
    }
  },

  outputs: {
    userId: { type: 'string', description: 'Reactivated user ID' },
    reactivated: { type: 'boolean', description: 'Whether the user was reactivated' },
    activationUrl: {
      type: 'string',
      description: 'Activation URL (only returned when sendEmail is false)',
      optional: true,
    },
    activationToken: {
      type: 'string',
      description: 'Activation token (only returned when sendEmail is false)',
      optional: true,
    },
    success: { type: 'boolean', description: 'Operation success status' },
  },
}
