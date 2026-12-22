import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminMessageResponse,
  type GoogleWorkspaceAdminRevokeTokenParams,
  MESSAGE_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const revokeUserTokenTool: ToolConfig<
  GoogleWorkspaceAdminRevokeTokenParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_revoke_user_token',
  name: 'Google Workspace Revoke User Token',
  description:
    "Revoke a third-party app's access to a Google Workspace user's account. Find the client ID with List User Tokens",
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
    clientId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Client ID of the app to revoke',
    },
  },

  request: {
    url: (params) =>
      `${userPath(params.userKey)}/tokens/${safeUrlPathSegment(params.clientId, 'clientId')}`,
    method: 'DELETE',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'App access revoked' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
