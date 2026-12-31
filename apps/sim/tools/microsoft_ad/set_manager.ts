import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdSetManagerParams,
  MicrosoftAdSetManagerResponse,
} from '@/tools/microsoft_ad/types'
import { directoryObjectRef } from '@/tools/microsoft_ad/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const setManagerTool: ToolConfig<
  MicrosoftAdSetManagerParams,
  MicrosoftAdSetManagerResponse
> = {
  id: 'microsoft_ad_set_manager',
  name: 'Set Azure AD User Manager',
  description:
    "Set or replace a user's manager in Azure AD (Microsoft Entra ID). The manager can be another user or an organizational contact.",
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
      description: 'User ID or user principal name of the user whose manager is set',
    },
    managerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Object ID of the new manager',
    },
  },
  request: {
    url: (params) => {
      const userId = params.userId?.trim()
      if (!userId) throw new Error('User ID is required')
      return microsoftGraphUrl(`/v1.0/users/${safeUrlPathSegment(userId, 'userId')}/manager/$ref`)
    },
    method: 'PUT',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const managerId = params.managerId?.trim()
      if (!managerId) throw new Error('Manager ID is required')
      return directoryObjectRef(managerId, 'managerId')
    },
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdSetManagerParams) => {
    return {
      success: true,
      output: {
        updated: true,
        userId: params?.userId ?? '',
        managerId: params?.managerId ?? '',
      },
    }
  },
  outputs: {
    updated: { type: 'boolean', description: 'Whether the manager was set' },
    userId: { type: 'string', description: 'ID of the user whose manager was set' },
    managerId: { type: 'string', description: 'Object ID of the new manager' },
  },
}
