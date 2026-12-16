import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdDeleteRoleAssignmentParams,
  MicrosoftAdDeleteRoleAssignmentResponse,
} from '@/tools/microsoft_ad/types'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const deleteRoleAssignmentTool: ToolConfig<
  MicrosoftAdDeleteRoleAssignmentParams,
  MicrosoftAdDeleteRoleAssignmentResponse
> = {
  id: 'microsoft_ad_delete_role_assignment',
  name: 'Delete Azure AD Role Assignment',
  description:
    'Remove an administrator role assignment in Microsoft Entra ID. The principal itself is not deleted. The signed-in user needs Privileged Role Administrator.',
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
    roleAssignmentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the role assignment to remove, from List Role Assignments',
    },
  },
  request: {
    url: (params) => {
      const roleAssignmentId = params.roleAssignmentId?.trim()
      if (!roleAssignmentId) throw new Error('Role assignment ID is required')
      return microsoftGraphUrl(
        `/v1.0/roleManagement/directory/roleAssignments/${safeUrlPathSegment(roleAssignmentId, 'roleAssignmentId')}`
      )
    },
    method: 'DELETE',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (
    _response: Response,
    params?: MicrosoftAdDeleteRoleAssignmentParams
  ) => {
    return {
      success: true,
      output: {
        deleted: true,
        roleAssignmentId: params?.roleAssignmentId ?? '',
      },
    }
  },
  outputs: {
    deleted: { type: 'boolean', description: 'Whether the role assignment was removed' },
    roleAssignmentId: { type: 'string', description: 'ID of the role assignment that was removed' },
  },
}
