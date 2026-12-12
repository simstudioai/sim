import { toArray, toRecord } from '@sim/utils/object'
import type {
  GoogleWorkspaceAdminListBackupCodesResponse,
  GoogleWorkspaceAdminUserKeyParams,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  readJson,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listBackupCodesTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminListBackupCodesResponse
> = {
  id: 'google_workspace_admin_list_backup_codes',
  name: 'Google Workspace List Backup Codes',
  description:
    'List the unused backup verification codes of a Google Workspace user. Each code signs the user in once, so treat the output as a secret',
  version: '1.0.0',
  effect: 'read',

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
    url: (params) => `${userPath(params.userKey)}/verificationCodes`,
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    const verificationCodes = toArray(data.items).flatMap((item) => {
      const code = toRecord(item).verificationCode
      return typeof code === 'string' ? [code] : []
    })
    return { success: true, output: { verificationCodes } }
  },

  outputs: {
    verificationCodes: {
      type: 'array',
      description: 'Unused backup verification codes',
      items: { type: 'string', description: 'Backup verification code' },
    },
  },
}
