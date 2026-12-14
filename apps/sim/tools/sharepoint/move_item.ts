import { DRIVE_ITEM_OUTPUT_PROPERTIES } from '@/tools/sharepoint/outputs'
import type { SharepointMoveItemResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { driveItemUrl, mapDriveItem, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/** Graph cannot move an item between libraries with this request; Copy Item does that. */
export const moveItemTool: ToolConfig<SharepointToolParams, SharepointMoveItemResponse> = {
  id: 'sharepoint_move_item',
  name: 'Move or Rename SharePoint File or Folder',
  description:
    'Move a file or folder to another folder in the same SharePoint document library, rename it, or both',
  version: '1.0.0',
  effect: 'write',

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
      description: 'The ID of the file or folder to move',
    },
    destinationFolderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The ID of the destination folder in the same library. Leave empty to only rename',
    },
    newName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional new name. Example: final-report.docx',
    },
  },

  request: {
    url: (params) => driveItemUrl(params.driveId, params.driveItemId),
    method: 'PATCH',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => {
      const destinationFolderId = optionalTrim(params.destinationFolderId)
      const newName = optionalTrim(params.newName)
      if (!destinationFolderId && !newName) {
        throw new Error('Provide destinationFolderId, newName, or both')
      }
      return {
        ...(destinationFolderId ? { parentReference: { id: destinationFolderId } } : {}),
        ...(newName ? { name: newName } : {}),
      }
    },
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    return { success: true, output: { driveItem: mapDriveItem(data) } }
  },

  outputs: {
    driveItem: {
      type: 'object',
      description: 'The moved or renamed item',
      properties: DRIVE_ITEM_OUTPUT_PROPERTIES,
    },
  },
}
