import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminCreateUserParams,
  type GoogleWorkspaceAdminUserResponse,
  USER_OUTPUT,
  USER_PROFILE_PARAMS,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  buildUserProfileFields,
  DIRECTORY_API_BASE,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapUser,
  readJson,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const createUserTool: ToolConfig<
  GoogleWorkspaceAdminCreateUserParams,
  GoogleWorkspaceAdminUserResponse
> = {
  id: 'google_workspace_admin_create_user',
  name: 'Google Workspace Create User',
  description:
    'Create a Google Workspace user with a name, password, org unit, manager, department, and custom fields',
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
    primaryEmail: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Primary email address for the new user, in a domain of the account',
    },
    givenName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'First name',
    },
    familyName: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Last name',
    },
    password: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Initial password, 8 to 100 ASCII characters. Google never returns it',
    },
    changePasswordAtNextLogin: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Make the user choose a new password at first sign-in',
    },
    orgUnitPath: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Org unit to place the user in, such as /Sales. Defaults to the top level',
    },
    recoveryEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Recovery email address',
    },
    recoveryPhone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Recovery phone in E.164 format, such as +16505551212',
    },
    ...USER_PROFILE_PARAMS,
  },

  request: {
    url: () => `${DIRECTORY_API_BASE}/users`,
    method: 'POST',
    headers: adminHeaders,
    body: (params) => {
      const orgUnitPath = params.orgUnitPath?.trim()
      const recoveryEmail = params.recoveryEmail?.trim()
      const recoveryPhone = params.recoveryPhone?.trim()
      return {
        primaryEmail: params.primaryEmail.trim(),
        name: { givenName: params.givenName.trim(), familyName: params.familyName.trim() },
        password: params.password,
        ...(params.changePasswordAtNextLogin !== undefined
          ? { changePasswordAtNextLogin: params.changePasswordAtNextLogin }
          : {}),
        ...(orgUnitPath ? { orgUnitPath } : {}),
        ...(recoveryEmail ? { recoveryEmail } : {}),
        ...(recoveryPhone ? { recoveryPhone } : {}),
        ...buildUserProfileFields(params),
      }
    },
  },

  transformResponse: async (response) => {
    return { success: true, output: { user: mapUser(await readJson(response)) } }
  },

  outputs: {
    user: USER_OUTPUT,
  },
}
