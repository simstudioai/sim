import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdAddGroupOwnerResponse,
  MicrosoftAdGroupOwnerParams,
} from '@/tools/microsoft_ad/types'
import { directoryObjectRef } from '@/tools/microsoft_ad/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const addGroupOwnerTool: ToolConfig<
  MicrosoftAdGroupOwnerParams,
  MicrosoftAdAddGroupOwnerResponse
> = {
  id: 'microsoft_ad_add_group_owner',
  name: 'Add Azure AD Group Owner',
  description:
    'Add a user or service principal as an owner of a group in Azure AD (Microsoft Entra ID). The signed-in user needs to own the group or hold Groups Administrator; User Administrator and Directory Writers can add user owners only.',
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
      description: 'Object ID of the user or service principal to add as an owner',
    },
  },
  request: {
    url: (params) => {
      const groupId = params.groupId?.trim()
      if (!groupId) throw new Error('Group ID is required')
      return microsoftGraphUrl(`/v1.0/groups/${safeUrlPathSegment(groupId, 'groupId')}/owners/$ref`)
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const ownerId = params.ownerId?.trim()
      if (!ownerId) throw new Error('Owner ID is required')
      return directoryObjectRef(ownerId, 'ownerId')
    },
  },
  transformResponse: async (_response: Response, params?: MicrosoftAdGroupOwnerParams) => {
    return {
      success: true,
      output: {
        added: true,
        groupId: params?.groupId ?? '',
        ownerId: params?.ownerId ?? '',
      },
    }
  },
  outputs: {
    added: { type: 'boolean', description: 'Whether the owner was added' },
    groupId: { type: 'string', description: 'Group ID' },
    ownerId: { type: 'string', description: 'Object ID of the owner that was added' },
  },
}
