import { ErrorExtractorId } from '@/tools/error-extractors'
import {
  DATA_TRANSFER_OUTPUT,
  type GoogleWorkspaceAdminCreateDataTransferParams,
  type GoogleWorkspaceAdminDataTransferResponse,
} from '@/tools/google_workspace_admin/types'
import {
  adminHeaders,
  DATA_TRANSFER_API_BASE,
  GOOGLE_WORKSPACE_ADMIN_SCOPES,
  mapDataTransfer,
  parseTransferParams,
  readJson,
} from '@/tools/google_workspace_admin/utils'
import type { ToolConfig } from '@/tools/types'

export const createDataTransferTool: ToolConfig<
  GoogleWorkspaceAdminCreateDataTransferParams,
  GoogleWorkspaceAdminDataTransferResponse
> = {
  id: 'google_workspace_admin_create_data_transfer',
  name: 'Google Workspace Transfer Data',
  description:
    "Transfer ownership of one application's data from one user to another, such as a leaver's Drive files to their manager. Google runs the transfer in the background; check it with Get Data Transfer",
  version: '1.0.0',
  effect: 'write',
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
    oldOwnerUserId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Unique user ID of the source user, from Get User. An email is not accepted',
    },
    newOwnerUserId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Unique user ID of the destination user, from Get User. An email is not accepted',
    },
    applicationId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Application ID from List Transfer Applications, such as 55656082996 for Drive and Docs or 435070579839 for Calendar',
    },
    applicationTransferParams: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Transfer parameters as a JSON array, such as [{"key": "PRIVACY_LEVEL", "value": ["PRIVATE", "SHARED"]}] to move all Drive files. Drive moves only shared files when this is blank',
    },
  },

  request: {
    url: () => `${DATA_TRANSFER_API_BASE}/transfers`,
    method: 'POST',
    headers: adminHeaders,
    body: (params) => {
      const transferParams = parseTransferParams(params.applicationTransferParams)
      return {
        oldOwnerUserId: params.oldOwnerUserId.trim(),
        newOwnerUserId: params.newOwnerUserId.trim(),
        applicationDataTransfers: [
          {
            applicationId: params.applicationId.trim(),
            ...(transferParams ? { applicationTransferParams: transferParams } : {}),
          },
        ],
      }
    },
  },

  transformResponse: async (response) => {
    return { success: true, output: { transfer: mapDataTransfer(await readJson(response)) } }
  },

  outputs: {
    transfer: DATA_TRANSFER_OUTPUT,
  },
}
