import { toStringOrNull } from '@sim/utils/coerce'
import { toArray } from '@sim/utils/object'
import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  DATA_TRANSFERS_OUTPUT,
  type GoogleWorkspaceAdminListDataTransfersParams,
  type GoogleWorkspaceAdminListDataTransfersResponse,
  NEXT_PAGE_TOKEN_OUTPUT,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  DATA_TRANSFER_API_BASE,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapDataTransfer,
  readJson,
  setQueryParams,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const listDataTransfersTool: ToolConfig<
  GoogleWorkspaceAdminListDataTransfersParams,
  GoogleWorkspaceAdminListDataTransfersResponse
> = {
  id: 'google_workspace_admin_list_data_transfers',
  name: 'Google Workspace List Data Transfers',
  description:
    'List data transfers, optionally filtered by source user, destination user, or status',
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
    oldOwnerUserId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transfers from this user ID',
    },
    newOwnerUserId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transfers to this user ID',
    },
    status: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only transfers with this status',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Transfers per page, 1 to 500. Defaults to 100',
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
      const url = new URL(`${DATA_TRANSFER_API_BASE}/transfers`)
      setQueryParams(url, {
        customerId: params.customerId?.trim(),
        oldOwnerUserId: params.oldOwnerUserId?.trim(),
        newOwnerUserId: params.newOwnerUserId?.trim(),
        status: params.status?.trim(),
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
        transfers: toArray(data.dataTransfers).map(mapDataTransfer),
        nextPageToken: toStringOrNull(data.nextPageToken),
      },
    }
  },

  outputs: {
    transfers: DATA_TRANSFERS_OUTPUT,
    nextPageToken: NEXT_PAGE_TOKEN_OUTPUT,
  },
}
