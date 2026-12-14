import { toArray } from '@sim/utils/object'
import { DRIVE_ITEM_OUTPUT_PROPERTIES } from '@/tools/sharepoint/outputs'
import type { SharepointDriveItemsResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import {
  assertGraphNextPageUrlForCollection,
  driveItemUrl,
  driveUrl,
  getGraphNextPageUrl,
  mapDriveItem,
  optionalInteger,
  optionalTrim,
} from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listFolderTool: ToolConfig<SharepointToolParams, SharepointDriveItemsResponse> = {
  id: 'sharepoint_list_folder',
  name: 'List SharePoint Folder',
  description:
    'List the files and folders in a SharePoint document library folder (the library root by default)',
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
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The ID of the folder to list. Leave empty to list the library root',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of items per page (1-999)',
    },
    nextPageUrl: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full @odata.nextLink URL from a previous Microsoft Graph page response',
    },
  },

  request: {
    url: (params) => {
      if (params.nextPageUrl) {
        return assertGraphNextPageUrlForCollection(params.nextPageUrl, ['children'])
      }
      const folderId = optionalTrim(params.folderId)
      const base = folderId
        ? driveItemUrl(params.driveId, folderId)
        : `${driveUrl(params.driveId)}/root`
      const top = optionalInteger(params.top, 'top', { min: 1, max: 999 })
      return `${base}/children${top ? `?$top=${top}` : ''}`
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    const values = toArray<Record<string, unknown>>(data.value)
    return {
      success: true,
      output: { items: values.map(mapDriveItem), nextPageUrl: getGraphNextPageUrl(data) },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Files and folders in the folder',
      items: { type: 'object', properties: DRIVE_ITEM_OUTPUT_PROPERTIES },
    },
    nextPageUrl: {
      type: 'string',
      description: 'Full Microsoft Graph @odata.nextLink URL for the next page of results',
      optional: true,
    },
  },
}
