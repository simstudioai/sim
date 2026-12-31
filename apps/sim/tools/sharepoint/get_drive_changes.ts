import { DELTA_OUTPUTS } from '@/tools/sharepoint/outputs'
import type { SharepointChangesResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import {
  DELTA_PARAMS,
  deltaRequestUrl,
  driveUrl,
  transformDeltaResponse,
} from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const getDriveChangesTool: ToolConfig<SharepointToolParams, SharepointChangesResponse> = {
  id: 'sharepoint_get_drive_changes',
  name: 'Get SharePoint Library Changes',
  description:
    'List files and folders added, changed or deleted in a SharePoint document library since a previous run',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'sharepoint',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the SharePoint API',
    },
    driveId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the document library (drive). Example: b!abc123def456',
    },
    ...DELTA_PARAMS,
  },

  request: {
    url: (params) => deltaRequestUrl(params, () => `${driveUrl(params.driveId)}/root/delta`),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: transformDeltaResponse,

  outputs: DELTA_OUTPUTS,
}
