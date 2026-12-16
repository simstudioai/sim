import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminListLicensesParams,
  type GoogleWorkspaceAdminListLicensesResponse,
  LICENSES_OUTPUT,
  NEXT_PAGE_TOKEN_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  LICENSING_API_BASE,
  licenseSkuPath,
  mapLicenseAssignment,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const listLicensesTool: ToolConfig<
  GoogleWorkspaceAdminListLicensesParams,
  GoogleWorkspaceAdminListLicensesResponse
> = {
  id: 'google_workspace_admin_list_licenses',
  name: 'Google Workspace List Licenses',
  description: 'List the users who hold a license for a product, or for one SKU of it',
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
      required: false,
      visibility: 'user-or-llm',
      description:
        'List only this SKU, such as 1010020027. Leave blank for every SKU of the product',
    },
    customerId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Customer ID from the Admin console (Account > Account settings), such as C01234567. Get User returns it as customerId',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Assignments per page, 1 to 1000. Defaults to 100',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Token from a previous call, to read the next page',
    },
  },

  request: {
    url: (params) => {
      const skuId = params.skuId?.trim()
      const url = new URL(
        skuId
          ? `${licenseSkuPath(params.productId, skuId)}/users`
          : `${LICENSING_API_BASE}/product/${safeUrlPathSegment(params.productId, 'productId')}/users`
      )
      setQueryParams(url, {
        customerId: params.customerId.trim(),
        maxResults: params.maxResults,
        pageToken: params.pageToken?.trim(),
      })
      return url.toString()
    },
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    const data = await readJson(response)
    return {
      success: true,
      output: {
        licenses: toArray(data.items).map(mapLicenseAssignment),
        nextPageToken: toStringOrNull(data.nextPageToken),
      },
    }
  },

  outputs: {
    licenses: LICENSES_OUTPUT,
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
