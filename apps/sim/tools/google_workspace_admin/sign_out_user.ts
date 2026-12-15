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

export const signOutUserTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_sign_out_user',
  name: 'Google Workspace Sign Out User',
  description:
    'Sign a Google Workspace user out of every web and device session, so they must sign in again',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.userSecurity],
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
    url: (params) => `${userPath(params.userKey)}/signOut`,
    method: 'POST',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'User signed out of all sessions' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
