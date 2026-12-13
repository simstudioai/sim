import type {
  MicrosoftAdListRoleAssignmentsParams,
  MicrosoftAdListRoleAssignmentsResponse,
} from '@/tools/microsoft_ad/types'
import { ROLE_ASSIGNMENT_OUTPUT_PROPERTIES } from '@/tools/microsoft_ad/types'
import { buildGraphCollectionUrl, mapRoleAssignment } from '@/tools/microsoft_ad/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listRoleAssignmentsTool: ToolConfig<
  MicrosoftAdListRoleAssignmentsParams,
  MicrosoftAdListRoleAssignmentsResponse
> = {
  id: 'microsoft_ad_list_role_assignments',
  name: 'List Azure AD Role Assignments',
  description:
    'List administrator role assignments in Microsoft Entra ID, for any role whether or not it has been activated. Filter by principal or role to see who holds what.',
  version: '1.0.0',
  effect: 'read',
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
    filter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "OData $filter, e.g. principalId eq '<object ID>' or roleDefinitionId eq '<role definition ID>'",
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
        return assertGraphNextPageUrlForCollection(params.nextLink, ['roleAssignments'])
      return buildGraphCollectionUrl('roleManagement/directory/roleAssignments', {
        select: 'id,principalId,roleDefinitionId,directoryScopeId',
        filter: params.filter?.trim() || undefined,
      })
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },
  transformResponse: async (response: Response) => {
    const data = await response.json()
    const roleAssignments = (data.value ?? []).map(mapRoleAssignment)
    return {
      success: true,
      output: {
        roleAssignments,
        roleAssignmentCount: roleAssignments.length,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },
  outputs: {
    roleAssignments: {
      type: 'array',
      description: 'Administrator role assignments',
      items: {
        type: 'object',
        properties: ROLE_ASSIGNMENT_OUTPUT_PROPERTIES,
      },
    },
    roleAssignmentCount: { type: 'number', description: 'Number of role assignments returned' },
    nextLink: {
      type: 'string',
      description: 'Continuation URL for the next page of results, or null if there are no more',
      optional: true,
    },
  },
}
