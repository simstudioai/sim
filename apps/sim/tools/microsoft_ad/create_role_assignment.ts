import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  MicrosoftAdCreateRoleAssignmentParams,
  MicrosoftAdCreateRoleAssignmentResponse,
} from '@/tools/microsoft_ad/types'
import { ROLE_ASSIGNMENT_OUTPUT_PROPERTIES } from '@/tools/microsoft_ad/types'
import { isGraphObjectId, mapRoleAssignment } from '@/tools/microsoft_ad/utils'
import type { ToolConfig } from '@/tools/types'

export const createRoleAssignmentTool: ToolConfig<
  MicrosoftAdCreateRoleAssignmentParams,
  MicrosoftAdCreateRoleAssignmentResponse
> = {
  id: 'microsoft_ad_create_role_assignment',
  name: 'Create Azure AD Role Assignment',
  description:
    'Assign an administrator role to a user, group or service principal in Microsoft Entra ID, tenant-wide or scoped to an administrative unit. Works for any role, including ones never activated. This is a privileged change; the signed-in user needs Privileged Role Administrator.',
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
    principalId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Object ID (GUID) of the user, group or service principal to assign',
    },
    roleDefinitionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the role definition to assign, from List Role Definitions',
    },
    directoryScopeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Scope of the assignment: "/" for the whole tenant (default) or /administrativeUnits/{id}',
    },
  },
  request: {
    url: () => microsoftGraphUrl('/v1.0/roleManagement/directory/roleAssignments'),
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const principalId = params.principalId?.trim()
      if (!principalId) throw new Error('Principal ID is required')
      if (!isGraphObjectId(principalId)) {
        throw new Error('Principal ID must be an object ID (GUID), not a user principal name')
      }
      const roleDefinitionId = params.roleDefinitionId?.trim()
      if (!roleDefinitionId) throw new Error('Role definition ID is required')
      return {
        principalId,
        roleDefinitionId,
        directoryScopeId: params.directoryScopeId?.trim() || '/',
      }
    },
  },
  transformResponse: async (response: Response) => {
    const assignment = await response.json()
    return {
      success: true,
      output: {
        roleAssignment: mapRoleAssignment(assignment),
      },
    }
  },
  outputs: {
    roleAssignment: {
      type: 'object',
      description: 'The role assignment that was created',
      properties: ROLE_ASSIGNMENT_OUTPUT_PROPERTIES,
    },
  },
}
