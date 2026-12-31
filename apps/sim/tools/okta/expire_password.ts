import { createLogger } from '@sim/logger'
import { validateOktaDomain } from '@/lib/core/security/input-validation'
import type { OktaExpirePasswordParams, OktaExpirePasswordResponse } from '@/tools/okta/types'
import { isOktaFlagEnabled, oktaHeaders, throwOktaError } from '@/tools/okta/utils'
import { OKTA_CREDENTIAL_OAUTH } from '@/tools/shared/saved-credentials'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const logger = createLogger('OktaExpirePassword')

export const oktaExpirePasswordTool: ToolConfig<
  OktaExpirePasswordParams,
  OktaExpirePasswordResponse
> = {
  id: 'okta_expire_password',
  name: 'Expire Password in Okta',
  description:
    'Expire a user password so they must change it at their next sign-in. Can also replace it with a temporary password, which is returned, and sign the user out of every session.',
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
      description: 'User ID or login whose password to expire',
    },
    tempPassword: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Replace the password with a temporary one and return it (default: false). The user signs in with it and must then choose a new password',
    },
    revokeSessions: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Also sign the user out of every existing session (default: false). Okta accepts this only together with a temporary password',
    },
  },

  request: {
    /**
     * Okta documents `revokeSessions` only on the temporary-password variant,
     * so asking for it without a temporary password is refused rather than
     * silently ignored.
     */
    url: (params) => {
      const domain = validateOktaDomain(params.domain)
      const base = `https://${domain}/api/v1/users/${safeUrlPathSegment(params.userId, 'userId')}/lifecycle`
      const revokeSessions = isOktaFlagEnabled(params.revokeSessions)
      if (!isOktaFlagEnabled(params.tempPassword)) {
        if (revokeSessions) {
          throw new Error(
            'Okta can sign the user out only when the password is replaced with a temporary one. Turn on Set Temporary Password, or use Clear User Sessions.'
          )
        }
        return `${base}/expire_password`
      }
      return `${base}/expire_password_with_temp_password${revokeSessions ? '?revokeSessions=true' : ''}`
    },
    method: 'POST',
    headers: (params) => oktaHeaders(params.apiKey),
  },

  transformResponse: async (response: Response, params) => {
    if (!response.ok) {
      await throwOktaError(response, logger, 'Failed to expire password in Okta')
    }

    let temporaryPassword: string | null = null
    try {
      const data = await response.json()
      temporaryPassword = typeof data.tempPassword === 'string' ? data.tempPassword : null
    } catch {
      // The plain expiry answers with the user, never a temporary password
    }

    return {
      success: true,
      output: {
        userId: params?.userId ?? '',
        expired: true,
        temporaryPassword,
        success: true,
      },
    }
  },

  outputs: {
    userId: { type: 'string', description: 'User ID' },
    expired: { type: 'boolean', description: 'Whether the password was expired' },
    temporaryPassword: {
      type: 'string',
      description: 'Temporary password (only returned when a temporary password was requested)',
      optional: true,
    },
    success: { type: 'boolean', description: 'Operation success status' },
  },
}
