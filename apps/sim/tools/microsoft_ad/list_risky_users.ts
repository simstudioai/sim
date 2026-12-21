import type {
  MicrosoftAdListRiskyUsersParams,
  MicrosoftAdListRiskyUsersResponse,
} from '@/tools/microsoft_ad/types'
import { buildGraphCollectionUrl } from '@/tools/microsoft_ad/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listRiskyUsersTool: ToolConfig<
  MicrosoftAdListRiskyUsersParams,
  MicrosoftAdListRiskyUsersResponse
> = {
  id: 'microsoft_ad_list_risky_users',
  name: 'List Azure AD Risky Users',
  description:
    'List the users Microsoft Entra ID Protection considers at risk. Requires a Microsoft Entra ID P2 license. A Microsoft account connected before Sim requested risky user permissions must be reconnected, and the signed-in user needs Security Reader, Security Operator, Security Administrator or Global Reader.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-ad',
    requiredScopes: ['IdentityRiskyUser.Read.All'],
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Microsoft Graph API access token',
    },
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "OData $filter, e.g. riskLevel eq 'high' or riskState eq 'atRisk'",
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of risky users to return per page (max 500)',
    },
    nextLink: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Continuation URL from a previous response's 'nextLink' output, used to fetch the next page of results",
    },
  },
  request: {
    url: (params) => {
      if (params.nextLink)
        return assertGraphNextPageUrlForCollection(params.nextLink, ['riskyUsers'])
      return buildGraphCollectionUrl('identityProtection/riskyUsers', {
        filter: params.filter?.trim() || undefined,
        top: params.top,
      })
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (response: Response) => {
    const data = await response.json()
    const riskyUsers = (data.value ?? []).map((user: Record<string, unknown>) => ({
      id: user.id ?? null,
      userDisplayName: user.userDisplayName ?? null,
      userPrincipalName: user.userPrincipalName ?? null,
      riskLevel: user.riskLevel ?? null,
      riskState: user.riskState ?? null,
      riskDetail: user.riskDetail ?? null,
      riskLastUpdatedDateTime: user.riskLastUpdatedDateTime ?? null,
      isDeleted: user.isDeleted ?? null,
      isProcessing: user.isProcessing ?? null,
    }))
    return {
      success: true,
      output: {
        riskyUsers,
        riskyUserCount: riskyUsers.length,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },
  outputs: {
    riskyUsers: {
      type: 'array',
      description: 'Users considered at risk',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'User object ID' },
          userDisplayName: { type: 'string', description: 'Display name' },
          userPrincipalName: { type: 'string', description: 'User principal name' },
          riskLevel: { type: 'string', description: 'low, medium, high, hidden or none' },
          riskState: {
            type: 'string',
            description:
              'none, confirmedSafe, remediated, dismissed, atRisk or confirmedCompromised',
          },
          riskDetail: { type: 'string', description: 'Details of the detected risk' },
          riskLastUpdatedDateTime: { type: 'string', description: 'When the risk last changed' },
          isDeleted: { type: 'boolean', description: 'Whether the user is deleted' },
          isProcessing: {
            type: 'boolean',
            description: 'Whether Microsoft is still updating the risk state',
          },
        },
      },
    },
    riskyUserCount: { type: 'number', description: 'Number of risky users returned' },
    nextLink: {
      type: 'string',
      description: 'Continuation URL for the next page of results, or null if there are no more',
      optional: true,
    },
  },
}
