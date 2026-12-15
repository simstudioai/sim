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

/** Suspend and Unsuspend differ only in the `suspended` value they set. */
function createSuspensionTool(definition: {
  id: string
  name: string
  description: string
  suspended: boolean
}): ToolConfig<GoogleWorkspaceAdminUserKeyParams, GoogleWorkspaceAdminUserResponse> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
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
      body: () => ({ suspended: definition.suspended }),
    },

    transformResponse: async (response) => {
      return { success: true, output: { user: mapUser(await readJson(response)) } }
    },

    outputs: {
      user: USER_OUTPUT,
    },
  }
}

export const suspendUserTool = createSuspensionTool({
  id: 'google_workspace_admin_suspend_user',
  name: 'Google Workspace Suspend User',
  description: 'Suspend a Google Workspace user so they cannot sign in. Their data is kept',
  suspended: true,
})

export const unsuspendUserTool = createSuspensionTool({
  id: 'google_workspace_admin_unsuspend_user',
  name: 'Google Workspace Unsuspend User',
  description: 'Lift the suspension on a Google Workspace user so they can sign in again',
  suspended: false,
})
