import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminLicenseParams,
  type GoogleWorkspaceAdminMessageResponse,
  MESSAGE_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  licenseSkuPath,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const removeLicenseTool: ToolConfig<
  GoogleWorkspaceAdminLicenseParams,
  GoogleWorkspaceAdminMessageResponse
> = {
  id: 'google_workspace_admin_remove_license',
  name: 'Google Workspace Remove License',
  description: 'Remove a product license from a user, freeing it for someone else',
  version: '1.0.0',
  effect: 'write',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.licensing],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    productId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Product ID, such as Google-Apps for Google Workspace',
    },
    skuId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'SKU ID, such as 1010020027 for Business Starter or 1010020028 for Business Standard',
    },
    userId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: "User's current primary email address",
    },
  },

  request: {
    url: (params) =>
      `${licenseSkuPath(params.productId, params.skuId)}/user/${safeUrlPathSegment(params.userId, 'userId')}`,
    method: 'DELETE',
    headers: adminHeaders,
  },

  transformResponse: async () => {
    return { success: true, output: { message: 'License removed' } }
  },

  outputs: {
    message: MESSAGE_OUTPUT,
  },
}
