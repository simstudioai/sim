import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdSetPasswordParams,
  MicrosoftAdSetPasswordResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const setPasswordTool: ToolConfig<
  MicrosoftAdSetPasswordParams,
  MicrosoftAdSetPasswordResponse
> = {
  id: 'microsoft_ad_set_password',
  name: 'Set Microsoft Entra ID User Password',
  description:
    'Set a specific password on a user by updating their password profile. Cannot be used for federated users. Microsoft Graph requires the User-PasswordProfile.ReadWrite.All permission, so a Microsoft account connected before Sim requested it must be reconnected. The signed-in user (or the app) needs User Administrator for non-admin users, or Privileged Authentication Administrator for administrators.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-ad',
    requiredScopes: ['User-PasswordProfile.ReadWrite.All'],
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Microsoft Graph API access token',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'User ID or user principal name whose password should be set',
    },
    password: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description:
        'The new password, sent exactly as entered. Must satisfy the tenant password policy.',
    },
    forceChangePasswordNextSignIn: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether the user must change this password at their next sign-in. Defaults to true.',
    },
    forceChangePasswordNextSignInWithMfa: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Whether the user must complete multifactor authentication before being forced to change the password',
    },
  },
  request: {
    url: (params) => {
      const userId = params.userId?.trim()
      if (!userId) throw new Error('User ID is required')
      return microsoftGraphUrl(`/v1.0/users/${safeUrlPathSegment(userId, 'userId')}`)
    },
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const password = params.password
      if (!password?.trim()) throw new Error('Password is required')
      const passwordProfile: Record<string, unknown> = {
        password,
        forceChangePasswordNextSignIn: params.forceChangePasswordNextSignIn !== false,
      }
      if (params.forceChangePasswordNextSignInWithMfa !== undefined) {
        passwordProfile.forceChangePasswordNextSignInWithMfa =
          params.forceChangePasswordNextSignInWithMfa
      }
      return { passwordProfile }
    },
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdSetPasswordParams) => {
    return {
      success: true,
      output: {
        updated: true,
        userId: params?.userId ?? '',
        forceChangePasswordNextSignIn: params?.forceChangePasswordNextSignIn !== false,
      },
    }
  },
  outputs: {
    updated: { type: 'boolean', description: 'Whether the password was set successfully' },
    userId: { type: 'string', description: 'ID of the user whose password was set' },
    forceChangePasswordNextSignIn: {
      type: 'boolean',
      description: 'Whether the user must change the password at their next sign-in',
    },
  },
}
