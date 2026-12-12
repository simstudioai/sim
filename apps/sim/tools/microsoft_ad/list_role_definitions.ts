import type {
  MicrosoftAdListRoleDefinitionsParams,
  MicrosoftAdListRoleDefinitionsResponse,
} from '@/tools/microsoft_ad/types'
import { buildGraphCollectionUrl } from '@/tools/microsoft_ad/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listRoleDefinitionsTool: ToolConfig<
  MicrosoftAdListRoleDefinitionsParams,
  MicrosoftAdListRoleDefinitionsResponse
> = {
  id: 'microsoft_ad_list_role_definitions',
  name: 'List Azure AD Role Definitions',
  description:
    'List every built-in and custom administrator role in Microsoft Entra ID, whether or not it has been activated. Use the returned ID as the role definition ID when creating a role assignment.',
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
        "OData $filter on id, displayName or isBuiltIn (eq and in only), e.g. displayName eq 'User Administrator'",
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
        return assertGraphNextPageUrlForCollection(params.nextLink, ['roleDefinitions'])
      return buildGraphCollectionUrl('roleManagement/directory/roleDefinitions', {
        select: 'id,displayName,description,isBuiltIn,isEnabled,templateId',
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
    const roleDefinitions = (data.value ?? []).map((role: Record<string, unknown>) => ({
      id: role.id ?? null,
      displayName: role.displayName ?? null,
      description: role.description ?? null,
      isBuiltIn: role.isBuiltIn ?? null,
      isEnabled: role.isEnabled ?? null,
      templateId: role.templateId ?? null,
    }))
    return {
      success: true,
      output: {
        roleDefinitions,
        roleDefinitionCount: roleDefinitions.length,
        nextLink: getGraphNextPageUrl(data) ?? null,
      },
    }
  },
  outputs: {
    roleDefinitions: {
      type: 'array',
      description: 'Administrator role definitions',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Role definition ID, used as roleDefinitionId' },
          displayName: { type: 'string', description: 'Role name' },
          description: { type: 'string', description: 'Role description' },
          isBuiltIn: { type: 'boolean', description: 'Whether the role is built in or custom' },
          isEnabled: { type: 'boolean', description: 'Whether the role is enabled' },
          templateId: { type: 'string', description: 'Role template ID' },
        },
      },
    },
    roleDefinitionCount: { type: 'number', description: 'Number of role definitions returned' },
    nextLink: {
      type: 'string',
      description: 'Continuation URL for the next page of results, or null if there are no more',
      optional: true,
    },
  },
}
