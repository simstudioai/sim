import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  type GoogleWorkspaceAdminListTransferApplicationsParams,
  type GoogleWorkspaceAdminListTransferApplicationsResponse,
  NEXT_PAGE_TOKEN_OUTPUT,
  TRANSFER_APPLICATIONS_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  DATA_TRANSFER_API_BASE,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapTransferApplication,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listTransferApplicationsTool: ToolConfig<
  GoogleWorkspaceAdminListTransferApplicationsParams,
  GoogleWorkspaceAdminListTransferApplicationsResponse
> = {
  id: 'google_workspace_admin_list_transfer_applications',
  name: 'Google Workspace List Transfer Applications',
  description:
    'List the applications whose data can be transferred between users, with their IDs and transfer parameters',
  version: '1.0.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.NESTED_ERROR_OBJECT,

  oauth: {
    required: true,
    provider: 'google-workspace-admin',
    requiredScopes: [GOOGLE_WORKSPACE_ADMIN_SCOPES.dataTransfer],
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    customerId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Customer ID of the account. Leave blank for your own account',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Applications per page, 1 to 500. Defaults to 100',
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
      const url = new URL(`${DATA_TRANSFER_API_BASE}/applications`)
      setQueryParams(url, {
        customerId: params.customerId?.trim(),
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
        applications: toArray(data.applications).map(mapTransferApplication),
        nextPageToken: toStringOrNull(data.nextPageToken),
      },
    }
  },

  outputs: {
    applications: TRANSFER_APPLICATIONS_OUTPUT,
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
