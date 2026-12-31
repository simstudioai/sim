import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdGroupOwnerParams,
  MicrosoftAdRemoveGroupOwnerResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const removeGroupOwnerTool: ToolConfig<
  MicrosoftAdGroupOwnerParams,
  MicrosoftAdRemoveGroupOwnerResponse
> = {
  id: 'microsoft_ad_remove_group_owner',
  name: 'Remove Azure AD Group Owner',
  description:
    "Remove an owner from a group in Azure AD (Microsoft Entra ID). A group's last user owner cannot be removed. Needs the same roles as Add Group Owner.",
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
    groupId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Group ID',
    },
    ownerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Object ID of the owner to remove',
    },
  },
  request: {
    url: (params) => {
      const groupId = params.groupId?.trim()
      if (!groupId) throw new Error('Group ID is required')
      const ownerId = params.ownerId?.trim()
      if (!ownerId) throw new Error('Owner ID is required')
      return microsoftGraphUrl(
        `/v1.0/groups/${safeUrlPathSegment(groupId, 'groupId')}/owners/${safeUrlPathSegment(ownerId, 'ownerId')}/$ref`
      )
    },
    method: 'DELETE',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdGroupOwnerParams) => {
    return {
      success: true,
      output: {
        removed: true,
        groupId: params?.groupId ?? '',
        ownerId: params?.ownerId ?? '',
      },
    }
  },
  outputs: {
    removed: { type: 'boolean', description: 'Whether the owner was removed' },
    groupId: { type: 'string', description: 'Group ID' },
    ownerId: { type: 'string', description: 'Object ID of the owner that was removed' },
  },
}
