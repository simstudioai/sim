import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminLicenseParams,
  type GoogleWorkspaceAdminLicenseResponse,
  LICENSE_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  licenseSkuPath,
  mapLicenseAssignment,
  readJson,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getLicenseTool: ToolConfig<
  GoogleWorkspaceAdminLicenseParams,
  GoogleWorkspaceAdminLicenseResponse
> = {
  id: 'google_workspace_admin_get_license',
  name: 'Google Workspace Get License',
  description: "Get a user's license assignment for a product SKU",
  version: '1.0.0',
  effect: 'read',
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
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    return {
      success: true,
      output: { license: mapLicenseAssignment(await readJson(response)) },
    }
  },

  outputs: {
    license: LICENSE_OUTPUT,
  },
}
