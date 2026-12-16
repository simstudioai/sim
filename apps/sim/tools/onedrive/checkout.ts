import type { OneDriveItemActionResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import { DRIVE_ID_PARAM, driveItemUrl, requireItemId } from '@/tools/onedrive/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * Check-out locks a file so others cannot edit it, and keeps your changes hidden until check-in.
 * It applies to libraries that require check-out (OneDrive for work or school and SharePoint).
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-checkout
 */
export const checkoutTool: ToolConfig<OneDriveToolParams, OneDriveItemActionResponse> = {
  id: 'onedrive_checkout',
  name: 'Check Out OneDrive File',
  description:
    'Check out a file so others cannot edit it until it is checked in (OneDrive for work or school and SharePoint)',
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
      description: 'The ID of the file to check out',
    },
  },

  request: {
    url: (params) => `${driveItemUrl(params.driveId, requireItemId(params.fileId))}/checkout`,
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
    success: { type: 'boolean', description: 'Whether the file was checked out' },
    fileId: { type: 'string', description: 'The ID of the file' },
    done: { type: 'boolean', description: 'Confirmation that the file was checked out' },
  },
}
