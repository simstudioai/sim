import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdConfirmUserCompromisedResponse,
  MicrosoftAdUserRiskParams,
} from '@/tools/microsoft_ad/types'
import { parseIdList } from '@/tools/microsoft_ad/utils'
import type { ToolConfig } from '@/tools/types'

export const confirmUserCompromisedTool: ToolConfig<
  MicrosoftAdUserRiskParams,
  MicrosoftAdConfirmUserCompromisedResponse
> = {
  id: 'microsoft_ad_confirm_user_compromised',
  name: 'Confirm Azure AD User Compromised',
  description:
    'Confirm that one or more users are compromised in Microsoft Entra ID Protection, setting their risk level to high. Risk-based policies can then block them. Requires a Microsoft Entra ID P2 license. A Microsoft account connected before Sim requested risky user permissions must be reconnected, and the signed-in user needs Security Administrator.',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-ad',
    requiredScopes: ['IdentityRiskyUser.ReadWrite.All'],
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Microsoft Graph API access token',
    },
    userIds: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comma-separated object IDs of the users',
    },
  },
  request: {
    url: () => microsoftGraphUrl('/v1.0/identityProtection/riskyUsers/confirmCompromised'),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const userIds = parseIdList(params.userIds)
      if (userIds.length === 0) throw new Error('Provide at least one user ID')
      return { userIds }
    },
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdUserRiskParams) => {
    return {
      success: true,
      output: {
        confirmed: true,
        userIds: parseIdList(params?.userIds),
      },
    }
  },
  outputs: {
    confirmed: { type: 'boolean', description: 'Whether the users were confirmed compromised' },
    userIds: { type: 'array', description: 'Object IDs of the users' },
  },
}
