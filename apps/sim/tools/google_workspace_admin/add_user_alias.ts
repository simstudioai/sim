import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ALIAS_OUTPUT,
  type GoogleWorkspaceAdminAliasResponse,
  type GoogleWorkspaceAdminUserAliasParams,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapUserAlias,
  readJson,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const addUserAliasTool: ToolConfig<
  GoogleWorkspaceAdminUserAliasParams,
  GoogleWorkspaceAdminAliasResponse
> = {
  id: 'google_workspace_admin_add_user_alias',
  name: 'Google Workspace Add User Alias',
  description:
    "Add an alias email address to a Google Workspace user. Mail sent to the alias reaches the user's inbox. The alias must use a domain of the account",
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.user],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    userKey: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Primary email, alias email, or unique ID of the user to add the alias to',
    },
    alias: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Alias email address to add, such as jane.doe@example.com',
    },
  },

  request: {
    url: (params) => `${userPath(params.userKey)}/aliases`,
    method: 'POST',
    headers: adminHeaders,
    body: (params) => ({ alias: params.alias.trim() }),
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    return { success: true, output: { alias: mapUserAlias(data) } }
  },

  outputs: {
    alias: ALIAS_OUTPUT,
  },
}
