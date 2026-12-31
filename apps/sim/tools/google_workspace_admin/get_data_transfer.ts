import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  DATA_TRANSFER_OUTPUT,
  type GoogleWorkspaceAdminDataTransferResponse,
  type GoogleWorkspaceAdminGetDataTransferParams,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  DATA_TRANSFER_API_BASE,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapDataTransfer,
  readJson,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const getDataTransferTool: ToolConfig<
  GoogleWorkspaceAdminGetDataTransferParams,
  GoogleWorkspaceAdminDataTransferResponse
> = {
  id: 'google_workspace_admin_get_data_transfer',
  name: 'Google Workspace Get Data Transfer',
  description: 'Get the status of a data transfer',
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
    dataTransferId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the data transfer, from Transfer Data',
    },
  },

  request: {
    url: (params) =>
      `${DATA_TRANSFER_API_BASE}/transfers/${safeUrlPathSegment(params.dataTransferId, 'dataTransferId')}`,
    method: 'GET',
    headers: adminHeaders,
  },

  transformResponse: async (response) => {
    return { success: true, output: { transfer: mapDataTransfer(await readJson(response)) } }
  },

  outputs: {
    transfer: DATA_TRANSFER_OUTPUT,
  },
}
