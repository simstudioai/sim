import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminMessageResponse,
  type GoogleWorkspaceAdminUndeleteUserParams,
  MESSAGE_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const undeleteUserTool: ToolConfig<
  GoogleWorkspaceAdminUndeleteUserParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_undelete_user',
  name: 'Google Workspace Undelete User',
  description:
    'Restore a Google Workspace user deleted in the last 20 days. Only a super admin can undelete. Find the user ID with List Users and Show Deleted',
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
      description: 'Unique ID of the deleted user. An email address is not accepted here',
    },
    orgUnitPath: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Org unit to restore the user into, such as /Sales. Leave blank to let Google choose',
    },
  },

  request: {
    url: (params) => `${userPath(params.userKey)}/undelete`,
    method: 'POST',
    headers: adminHeaders,
    body: (params) => {
      const orgUnitPath = params.orgUnitPath?.trim()
      return orgUnitPath ? { orgUnitPath } : {}
    },
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'User restored' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
