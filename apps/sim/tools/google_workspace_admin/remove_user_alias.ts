import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminMessageResponse,
  type GoogleWorkspaceAdminUserAliasParams,
  MESSAGE_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  userPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const removeUserAliasTool: ToolConfig<
  GoogleWorkspaceAdminUserAliasParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_remove_user_alias',
  name: 'Google Workspace Remove User Alias',
  description:
    'Remove an alias email address from a Google Workspace user. Mail sent to it stops reaching the user',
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
      description: 'Primary email, alias email, or unique ID of the user the alias belongs to',
    },
    alias: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Alias email address to remove',
    },
  },

  request: {
    url: (params) =>
      `${userPath(params.userKey)}/aliases/${safeUrlPathSegment(params.alias, 'alias')}`,
    method: 'DELETE',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'Alias removed' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
