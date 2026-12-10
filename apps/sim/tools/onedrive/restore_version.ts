import type { OneDriveItemActionResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import { DRIVE_ID_PARAM, driveItemUrl, requireItemId } from '@/tools/onedrive/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Restoring creates a new current version with the old content and keeps every existing version.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitemversion-restore
 */
export const restoreVersionTool: ToolConfig<OneDriveToolParams, OneDriveItemActionResponse> = {
  id: 'onedrive_restore_version',
  name: 'Restore OneDrive File Version',
  description:
    'Restore a previous version of a OneDrive file as the current version (existing versions are kept)',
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
      description: 'The ID of the file to restore',
    },
    versionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the version to restore, from List Versions',
    },
  },

  request: {
    url: (params) =>
      `${driveItemUrl(params.driveId, requireItemId(params.fileId))}/versions/${safeUrlPathSegment(params.versionId ?? '', 'versionId')}/restoreVersion`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (_response: Response, params?: OneDriveToolParams) => ({
    success: true,
    output: { fileId: params?.fileId ?? '', done: true },
  }),

  outputs: {
    success: { type: 'boolean', description: 'Whether the version was restored' },
    fileId: { type: 'string', description: 'The ID of the restored file' },
    done: { type: 'boolean', description: 'Confirmation that the version was restored' },
  },
}
