import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { normalizeStringArray } from '@/lib/core/utils/arrays'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  GoogleWorkspaceAdminListTokensResponse,
  GoogleWorkspaceAdminUserKeyParams,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  readJson,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listUserTokensTool: ToolConfig<
  GoogleWorkspaceAdminUserKeyParams,
  GoogleWorkspaceAdminListTokensResponse
> = {
  id: 'google_workspace_admin_list_user_tokens',
  name: 'Google Workspace List User Tokens',
  description: 'List the third-party apps a Google Workspace user has granted access to',
  version: '1.0.0',
  effect: 'read',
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
    url: (params) => `${userPath(params.userKey)}/tokens`,
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    const tokens = toArray(data.items).map((item) => {
      const token = toRecord(item)
      return {
        clientId: toStringOrNull(token.clientId),
        displayText: toStringOrNull(token.displayText),
        scopes: normalizeStringArray(token.scopes),
        anonymous: toBooleanOrNull(token.anonymous),
        nativeApp: toBooleanOrNull(token.nativeApp),
      }
    })
    return { success: true, output: { tokens } }
  },

  outputs: {
    tokens: {
      type: 'array',
      description: 'Apps the user has granted access to',
      items: {
        type: 'object',
        properties: {
          clientId: {
            type: 'string',
            description: 'Client ID of the app, used to revoke it',
            nullable: true,
          },
          displayText: { type: 'string', description: 'Name of the app', nullable: true },
          scopes: { type: 'array', description: 'Scopes the app was granted' },
          anonymous: {
            type: 'boolean',
            description: 'Whether the app is not registered with Google',
            nullable: true,
          },
          nativeApp: {
            type: 'boolean',
            description: 'Whether the app is installed on a desktop or mobile device',
            nullable: true,
          },
        },
      },
    },
  },
}
