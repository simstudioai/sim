import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminUserKeyParams,
  type GoogleWorkspaceAdminUserResponse,
  USER_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapUser,
  readJson,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const suspendUserTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminUserResponse
> = {
  id: 'google_workspace_admin_suspend_user',
  name: 'Google Workspace Suspend User',
  description: 'Suspend a Google Workspace user so they cannot sign in. Their data is kept',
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
      description: 'Primary email, alias email, or unique ID of the user',
    },
  },

  request: {
    url: (params) => userPath(params.userKey),
    method: 'PUT',
    headers: adminHeaders,
    body: () => ({ suspended: true }),
  },

  transformResponse: async (response) => {
    return { success: true, output: { user: mapUser(await readJson(response)) } }
  },

  outputs: {
    user: USER_OUTPUT,
  },
}
