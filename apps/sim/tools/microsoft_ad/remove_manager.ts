import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdRemoveManagerParams,
  MicrosoftAdRemoveManagerResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const removeManagerTool: ToolConfig<
  MicrosoftAdRemoveManagerParams,
  MicrosoftAdRemoveManagerResponse
> = {
  id: 'microsoft_ad_remove_manager',
  name: 'Remove Azure AD User Manager',
  description: "Remove a user's manager in Azure AD (Microsoft Entra ID)",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: 'nested-error-object',
  oauth: {
    required: true,
    provider: 'microsoft-ad',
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
      description: 'User ID or user principal name of the user whose manager is removed',
    },
  },
  request: {
    url: (params) => {
      const userId = params.userId?.trim()
      if (!userId) throw new Error('User ID is required')
      return microsoftGraphUrl(`/v1.0/users/${safeUrlPathSegment(userId, 'userId')}/manager/$ref`)
    },
    method: 'DELETE',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdRemoveManagerParams) => {
    return {
      success: true,
      output: {
        removed: true,
        userId: params?.userId ?? '',
      },
    }
  },
  outputs: {
    removed: { type: 'boolean', description: 'Whether the manager was removed' },
    userId: { type: 'string', description: 'ID of the user whose manager was removed' },
  },
}
