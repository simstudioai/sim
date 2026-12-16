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

export const assignLicenseTool: ToolConfig<
  GoogleWorkspaceAdminLicenseParams,
  GoogleWorkspaceAdminLicenseResponse
> = {
  id: 'google_workspace_admin_assign_license',
  name: 'Google Workspace Assign License',
  description: 'Assign a Google Workspace or other Google product license to a user',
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
    url: (params) => `${licenseSkuPath(params.productId, params.skuId)}/user`,
    method: 'POST',
    headers: adminHeaders,
    body: (params) => ({ userId: params.userId.trim() }),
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
