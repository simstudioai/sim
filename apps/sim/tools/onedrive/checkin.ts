import type { OneDriveItemActionResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import { DRIVE_ID_PARAM, driveItemUrl, requireItemId } from '@/tools/onedrive/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-checkin
 */
export const checkinTool: ToolConfig<OneDriveToolParams, OneDriveItemActionResponse> = {
  id: 'onedrive_checkin',
  name: 'Check In OneDrive File',
  description:
    'Check in a checked-out file so others can see your changes and edit it (OneDrive for work or school and SharePoint)',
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
      description: 'The ID of the file to check in',
    },
    comment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Check-in comment saved with the version',
    },
    checkInAs: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Set to "published" to publish the version; leave empty for the default',
    },
  },

  request: {
    url: (params) => `${driveItemUrl(params.driveId, requireItemId(params.fileId))}/checkin`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => ({
      comment: params.comment?.trim() ?? '',
      ...(params.checkInAs === 'published' && { checkInAs: 'published' }),
    }),
  },

  transformResponse: async (_response: Response, params?: OneDriveToolParams) => ({
    success: true,
    output: { fileId: params?.fileId ?? '', done: true },
  }),

  outputs: {
    success: { type: 'boolean', description: 'Whether the file was checked in' },
    fileId: { type: 'string', description: 'The ID of the file' },
    done: { type: 'boolean', description: 'Confirmation that the file was checked in' },
  },
}
