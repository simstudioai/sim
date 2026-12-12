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

export const generateBackupCodesTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_generate_backup_codes',
  name: 'Google Workspace Generate Backup Codes',
  description:
    'Generate a new set of backup verification codes for a Google Workspace user, replacing any old ones. Read them with List Backup Codes',
  version: '1.0.0',
  effect: 'write',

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
    url: (params) => `${userPath(params.userKey)}/verificationCodes/generate`,
    method: 'POST',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'New backup codes generated' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
