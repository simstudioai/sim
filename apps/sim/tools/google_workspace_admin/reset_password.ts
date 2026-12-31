import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminResetPasswordParams,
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

export const resetPasswordTool: ToolConfig<
  GoogleWorkspaceAdminResetPasswordParams,
  GoogleWorkspaceAdminUserResponse
> = {
  id: 'google_workspace_admin_reset_password',
  name: 'Google Workspace Reset Password',
  description:
    'Set a new password on a Google Workspace user, optionally making them change it at next sign-in. Existing sessions stay signed in; use Sign Out User to end them',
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
    password: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'New password, 8 to 100 ASCII characters. Google never returns it',
    },
    changePasswordAtNextLogin: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Make the user choose a new password at next sign-in. Has no effect for users who sign in through a third-party identity provider',
    },
  },

  request: {
    url: (params) => userPath(params.userKey),
    method: 'PUT',
    headers: adminHeaders,
    body: (params) => ({
      password: params.password,
      ...(params.changePasswordAtNextLogin !== undefined
        ? { changePasswordAtNextLogin: params.changePasswordAtNextLogin }
        : {}),
    }),
  },

  transformResponse: async (response) => {
    return { success: true, output: { user: mapUser(await readJson(response)) } }
  },

  outputs: {
    user: USER_OUTPUT,
  },
}
