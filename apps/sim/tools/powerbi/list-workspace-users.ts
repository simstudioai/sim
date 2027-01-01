import {
  POWERBI_WORKSPACE_USER_OUTPUT_PROPERTIES,
  type PowerBIListWorkspaceUsersParams,
  type PowerBIListWorkspaceUsersResponse,
} from '@/tools/powerbi/types'
import {
  POWERBI_ACCESS_TOKEN_PARAM,
  POWERBI_GROUP_ID_PARAM,
  powerBICollection,
  powerBIHeaders,
  powerBIInteger,
  powerBIUrl,
  projectPowerBIWorkspaceUser,
  readPowerBIJson,
} from '@/tools/powerbi/utils'
import type { ToolConfig } from '@/tools/types'

export const powerbiListWorkspaceUsersTool: ToolConfig<
  PowerBIListWorkspaceUsersParams,
  PowerBIListWorkspaceUsersResponse
> = {
  id: 'powerbi_list_workspace_users',
  name: 'Power BI List Workspace Users',
  description:
    'List the users, groups, and apps with access to a Power BI workspace and their roles. Permission changes can take time to appear.',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: 'nested-error-object',
  oauth: { required: true, provider: 'microsoft-powerbi' },
  params: {
    accessToken: POWERBI_ACCESS_TOKEN_PARAM,
    groupId: POWERBI_GROUP_ID_PARAM,
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of users to return',
    },
    skip: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of users to skip',
    },
  },
  request: {
    url: (params) =>
      powerBIUrl(['groups', params.groupId, 'users'], {
        $top: powerBIInteger(params.top, 'top', 0),
        $skip: powerBIInteger(params.skip, 'skip', 0),
      }),
    method: 'GET',
    headers: (params) => powerBIHeaders(params.accessToken),
  },
  transformResponse: async (response, _params, context) => {
    const users = powerBICollection(await readPowerBIJson(response, context?.signal)).map(
      projectPowerBIWorkspaceUser
    )
    return { success: true, output: { users, userCount: users.length } }
  },
  outputs: {
    users: {
      type: 'array',
      description: 'Principals with access to the workspace',
      items: { type: 'object', properties: POWERBI_WORKSPACE_USER_OUTPUT_PROPERTIES },
    },
    userCount: { type: 'number', description: 'Number of users returned by this request' },
  },
}
