import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminGetUserParams,
  type GoogleWorkspaceAdminUserResponse,
  USER_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapUser,
  readJson,
  setQueryParams,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const getUserTool: ToolConfig<
  GoogleWorkspaceAdminGetUserParams,
  GoogleWorkspaceAdminUserResponse
> = {
  id: 'google_workspace_admin_get_user',
  name: 'Google Workspace Get User',
  description: 'Get a Google Workspace user by email address, alias, or user ID',
  version: '1.0.0',
  effect: 'read',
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
    projection: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'basic (default), full, or custom. custom needs customFieldMask; full and custom return custom schema fields',
    },
    customFieldMask: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Comma-separated custom schema names to return when projection is custom',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(userPath(params.userKey))
      setQueryParams(url, {
        projection: params.projection,
        customFieldMask: params.customFieldMask?.trim(),
      })
      return url.toString()
    },
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    return { success: true, output: { user: mapUser(await readJson(response)) } }
  },

  outputs: {
    user: USER_OUTPUT,
  },
}
