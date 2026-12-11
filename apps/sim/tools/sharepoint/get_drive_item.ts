import { DRIVE_ITEM_OUTPUT_PROPERTIES } from '@/tools/sharepoint/outputs'
import type { SharepointGetDriveItemResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { driveItemUrl, mapDriveItem } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const getDriveItemTool: ToolConfig<SharepointToolParams, SharepointGetDriveItemResponse> = {
  id: 'sharepoint_get_drive_item',
  name: 'Get SharePoint Drive Item',
  description: 'Get metadata for a file or folder in a SharePoint document library',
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
    driveItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the file or folder (drive item) to retrieve',
    },
  },

  request: {
    url: (params) => driveItemUrl(params.driveId, params.driveItemId),
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    return { success: true, output: { driveItem: mapDriveItem(data) } }
  },

  outputs: {
    driveItem: {
      type: 'object',
      description: 'Metadata for the SharePoint file or folder',
      properties: DRIVE_ITEM_OUTPUT_PROPERTIES,
    },
  },
}
