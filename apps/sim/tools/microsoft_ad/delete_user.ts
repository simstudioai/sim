import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdDeleteUserParams,
  MicrosoftAdDeleteUserResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteUserTool: ToolConfig<
  MicrosoftAdDeleteUserParams,
  MicrosoftAdDeleteUserResponse
> = {
  id: 'microsoft_ad_delete_user',
  name: 'Delete Azure AD User',
  description:
    'Delete a user from Azure AD (Microsoft Entra ID). The user is moved to deleted items and can be restored within 30 days. The signed-in user needs User Administrator or Privileged Authentication Administrator. Deleting a user who holds an administrator role needs a higher administrator role and the Directory.AccessAsUser.All permission, which Sim does not request.',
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
      description: 'User ID or user principal name',
    },
  },
  request: {
    url: (params) => {
      const userId = params.userId?.trim()
      if (!userId) throw new Error('User ID is required')
      return microsoftGraphUrl(`/v1.0/users/${safeUrlPathSegment(userId, 'userId')}`)
    },
    method: 'DELETE',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdDeleteUserParams) => {
    return {
      success: true,
      output: {
        deleted: true,
        userId: params?.userId ?? '',
      },
    }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the deletion was successful' },
    userId: { type: 'string', description: 'ID of the deleted user' },
  },
}
