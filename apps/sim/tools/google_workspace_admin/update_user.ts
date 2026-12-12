import {
  type GoogleWorkspaceAdminUpdateUserParams,
  type GoogleWorkspaceAdminUserResponse,
  USER_OUTPUT,
  USER_PROFILE_PARAMS,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  buildUserProfileFields,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapUser,
  readJson,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const updateUserTool: ToolConfig<
  GoogleWorkspaceAdminUpdateUserParams,
  GoogleWorkspaceAdminUserResponse
> = {
  id: 'google_workspace_admin_update_user',
  name: 'Google Workspace Update User',
  description:
    "Change a Google Workspace user's name, primary email, org unit, recovery details, manager, department, job title, or custom fields. Fields left blank are unchanged",
  version: '1.0.0',
  effect: 'write',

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
    primaryEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New primary email address. The old one stays as an alias',
    },
    givenName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New first name',
    },
    familyName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New last name',
    },
    orgUnitPath: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Org unit to move the user to, such as /Former Employees',
    },
    recoveryEmail: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New recovery email address',
    },
    recoveryPhone: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New recovery phone in E.164 format, such as +16505551212',
    },
    ...USER_PROFILE_PARAMS,
  },

  request: {
    url: (params) => userPath(params.userKey),
    method: 'PATCH',
    headers: adminHeaders,
    body: (params) => {
      const body: Record<string, unknown> = {}
      const primaryEmail = params.primaryEmail?.trim()
      const givenName = params.givenName?.trim()
      const familyName = params.familyName?.trim()
      const orgUnitPath = params.orgUnitPath?.trim()
      const recoveryEmail = params.recoveryEmail?.trim()
      const recoveryPhone = params.recoveryPhone?.trim()
      if (primaryEmail) body.primaryEmail = primaryEmail
      if (givenName || familyName) {
        body.name = {
          ...(givenName ? { givenName } : {}),
          ...(familyName ? { familyName } : {}),
        }
      }
      if (orgUnitPath) body.orgUnitPath = orgUnitPath
      if (recoveryEmail) body.recoveryEmail = recoveryEmail
      if (recoveryPhone) body.recoveryPhone = recoveryPhone
      Object.assign(body, buildUserProfileFields(params))
      if (Object.keys(body).length === 0) {
        throw new Error('Set at least one field to update')
      }
      return body
    },
  },

  transformResponse: async (response) => {
    return { success: true, output: { user: mapUser(await readJson(response)) } }
  },

  outputs: {
    user: USER_OUTPUT,
  },
}
