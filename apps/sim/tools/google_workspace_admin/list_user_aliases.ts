import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  ALIASES_OUTPUT,
  type GoogleWorkspaceAdminListAliasesResponse,
  type GoogleWorkspaceAdminUserKeyParams,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapUserAlias,
  readJson,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listUserAliasesTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminListAliasesResponse
> = {
  id: 'google_workspace_admin_list_user_aliases',
  name: 'Google Workspace List User Aliases',
  description: 'List the alias email addresses of a Google Workspace user',
  version: '1.0.0',
  effect: 'read',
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
      description: 'Primary email, alias email, or unique ID of the user',
    },
  },

  request: {
    url: (params) => `${userPath(params.userKey)}/aliases`,
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    return { success: true, output: { aliases: toArray(data.aliases).map(mapUserAlias) } }
  },

  outputs: {
    aliases: ALIASES_OUTPUT,
  },
}
