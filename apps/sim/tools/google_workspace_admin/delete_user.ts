import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminMessageResponse,
  type GoogleWorkspaceAdminUserKeyParams,
  MESSAGE_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const deleteUserTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_delete_user',
  name: 'Google Workspace Delete User',
  description:
    'Delete a Google Workspace user. Google keeps the account for 20 days, during which Undelete User restores it',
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
      description: 'Primary email, alias email, or unique ID of the user to delete',
    },
  },

  request: {
    url: (params) => userPath(params.userKey),
    method: 'DELETE',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'User deleted' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
