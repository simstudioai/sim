import type { OneDriveCopyResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import { DRIVE_ID_PARAM } from '@/tools/onedrive/utils'
import type { InternalToolConfig } from '@/tools/types'

/**
 * Microsoft Graph processes driveItem copies asynchronously: a successful request returns
 * `202 Accepted` with a `Location` header pointing to a monitor URL, not the copied item itself.
 * Runs in process because Graph wants the destination drive ID, which may need a lookup first.
 * See https://learn.microsoft.com/en-us/graph/api/driveitem-copy
 */
export const copyTool: InternalToolConfig<OneDriveToolParams, OneDriveCopyResponse> = {
  id: 'onedrive_copy',
  name: 'Copy OneDrive File',
  description: 'Copy a file or folder to another location within OneDrive',
  version: '1.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'onedrive',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the OneDrive API',
    },
    driveId: DRIVE_ID_PARAM,
    fileId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the file or folder to copy',
    },
    destinationFolderId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the destination parent folder',
    },
    destinationDriveId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ID of the drive that holds the destination folder, when it differs from the source drive',
    },
    destinationFileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional new name for the copy (defaults to the original name)',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      driveId: params.driveId ?? null,
      fileId: params.fileId,
      destinationFolderId: params.destinationFolderId,
      destinationDriveId: params.destinationDriveId ?? null,
      destinationFileName: params.destinationFileName ?? null,
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()
    if (!data.success) throw new Error(data.error || 'Failed to start OneDrive copy')
    return data
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the copy request was accepted' },
    sourceFileId: { type: 'string', description: 'The ID of the file or folder that was copied' },
    name: { type: 'string', description: 'The requested name for the copy, if provided' },
    monitorUrl: {
      type: 'string',
      description:
        'URL to poll with Get Copy Status for the asynchronous copy (completes in the background). Absent if Graph accepted the copy without one',
      optional: true,
    },
  },
}
