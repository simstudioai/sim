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

export const turnOff2svTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_turn_off_2sv',
  name: 'Google Workspace Turn Off 2-Step Verification',
  description:
    'Turn off 2-Step Verification for a Google Workspace user, for example when they lose their second factor',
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
    url: (params) => `${userPath(params.userKey)}/twoStepVerification/turnOff`,
    method: 'POST',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: '2-Step Verification turned off' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
