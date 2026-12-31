import type { SharepointCopyItemResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { driveItemUrl, oneOf, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

const CONFLICT_BEHAVIORS = ['fail', 'replace', 'rename'] as const

function conflictQuery(value: unknown): string {
  const behavior = oneOf(value, CONFLICT_BEHAVIORS, 'conflictBehavior')
  return behavior ? `?@microsoft.graph.conflictBehavior=${behavior}` : ''
}

/**
 * Graph copies asynchronously: it answers `202 Accepted` with a monitor URL in `Location`
 * rather than the new item. A copy is limited to 30,000 items.
 * See https://learn.microsoft.com/en-us/graph/api/driveitem-copy
 */
export const copyItemTool: ToolConfig<SharepointToolParams, SharepointCopyItemResponse> = {
  id: 'sharepoint_copy_item',
  name: 'Copy SharePoint File or Folder',
  description:
    'Copy a file or folder to a folder in the same or another SharePoint document library. The copy finishes in the background',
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
      description: 'The ID of the source document library (drive). Example: b!abc123def456',
    },
    driveItemId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the file or folder to copy',
    },
    destinationDriveId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The ID of the destination library. Defaults to the source library',
    },
    destinationFolderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the destination folder',
    },
    newName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional new name for the copy. Example: report-copy.docx',
    },
    conflictBehavior: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'What to do if the name is taken: "fail" (default), "replace" (files only) or "rename"',
    },
  },

  request: {
    url: (params) =>
      `${driveItemUrl(params.driveId, params.driveItemId)}/copy${conflictQuery(params.conflictBehavior)}`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => {
      const destinationFolderId = optionalTrim(params.destinationFolderId)
      if (!destinationFolderId) throw new Error('destinationFolderId must be provided')
      const newName = optionalTrim(params.newName)
      return {
        parentReference: {
          driveId: optionalTrim(params.destinationDriveId) ?? optionalTrim(params.driveId),
          id: destinationFolderId,
        },
        ...(newName ? { name: newName } : {}),
      }
    },
  },

  transformResponse: async (response: Response, params) => {
    const monitorUrl = response.headers.get('location')
    if (response.status !== 202 || !monitorUrl) {
      throw new Error('Microsoft Graph did not accept the copy request')
    }
    return { success: true, output: { sourceItemId: params?.driveItemId ?? '', monitorUrl } }
  },

  outputs: {
    sourceItemId: { type: 'string', description: 'The ID of the item being copied' },
    monitorUrl: {
      type: 'string',
      description: 'URL that reports the progress of the background copy',
    },
  },
}
