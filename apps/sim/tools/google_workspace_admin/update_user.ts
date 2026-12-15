import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminUpdateUserParams,
  type GoogleWorkspaceAdminUserResponse,
  USER_OUTPUT,
  USER_PROFILE_PARAMS,
} from '@/tools/google_workspace_admin/types'
import { GOOGLE_WORKSPACE_ADMIN_SCOPES } from '@/tools/google_workspace_admin/utils'
import type { InternalToolConfig } from '@/tools/types'

export const updateUserTool: InternalToolConfig<
  GoogleWorkspaceAdminUpdateUserParams,
  GoogleWorkspaceAdminUserResponse
> = {
  id: 'google_workspace_admin_update_user',
  name: 'Google Workspace Update User',
  description:
    "Change a Google Workspace user's name, primary email, org unit, recovery details, manager, department, job title, or custom fields. Fields left blank are unchanged, and the user's other relations and organizations are kept",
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

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      userKey: params.userKey,
      primaryEmail: params.primaryEmail,
      givenName: params.givenName,
      familyName: params.familyName,
      orgUnitPath: params.orgUnitPath,
      recoveryEmail: params.recoveryEmail,
      recoveryPhone: params.recoveryPhone,
      managerEmail: params.managerEmail,
      department: params.department,
      jobTitle: params.jobTitle,
      customSchemas: params.customSchemas,
    }),
  },

  outputs: {
    user: USER_OUTPUT,
  },
}
