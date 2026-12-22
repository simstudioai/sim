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

export const invalidateBackupCodesTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_invalidate_backup_codes',
  name: 'Google Workspace Invalidate Backup Codes',
  description: 'Invalidate every backup verification code of a Google Workspace user',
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
    url: (params) => `${userPath(params.userKey)}/verificationCodes/invalidate`,
    method: 'POST',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'Backup codes invalidated' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
