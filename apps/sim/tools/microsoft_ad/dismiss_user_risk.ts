import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdDismissUserRiskResponse,
  MicrosoftAdUserRiskParams,
} from '@/tools/microsoft_ad/types'
import { parseIdList } from '@/tools/microsoft_ad/utils'
import type { ToolConfig } from '@/tools/types'

export const dismissUserRiskTool: ToolConfig<
  MicrosoftAdUserRiskParams,
  MicrosoftAdDismissUserRiskResponse
> = {
  id: 'microsoft_ad_dismiss_user_risk',
  name: 'Dismiss Azure AD User Risk',
  description:
    'Dismiss the risk of one or more users in Microsoft Entra ID Protection, setting their risk level to none. Requires a Microsoft Entra ID P2 license. A Microsoft account connected before Sim requested risky user permissions must be reconnected, and the signed-in user needs Security Administrator.',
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
    url: () => microsoftGraphUrl('/v1.0/identityProtection/riskyUsers/dismiss'),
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
        dismissed: true,
        userIds: parseIdList(params?.userIds),
      },
    }
  },
  outputs: {
    dismissed: { type: 'boolean', description: 'Whether the risk was dismissed' },
    userIds: { type: 'array', description: 'Object IDs of the users' },
  },
}
