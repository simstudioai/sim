import type { OneDriveItemActionResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import { DRIVE_ID_PARAM, driveItemUrl, requireItemId } from '@/tools/onedrive/utils'
import type { ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Only permissions that are not inherited (`inheritedFrom` is null) can be removed.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/permission-delete
 */
export const removePermissionTool: ToolConfig<OneDriveToolParams, OneDriveItemActionResponse> = {
  id: 'onedrive_remove_permission',
  name: 'Remove OneDrive Permission',
  description:
    'Remove a sharing link or a person’s access from a OneDrive file or folder (inherited permissions cannot be removed)',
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
      description: 'The ID of the file or folder',
    },
    permissionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the permission to remove, from List Permissions',
    },
  },

  request: {
    url: (params) =>
      `${driveItemUrl(params.driveId, requireItemId(params.fileId))}/permissions/${safeUrlPathSegment(params.permissionId ?? '', 'permissionId')}`,
    method: 'DELETE',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (_response: Response, params?: OneDriveToolParams) => ({
    success: true,
    output: { fileId: params?.fileId ?? '', done: true },
  }),

  outputs: {
    success: { type: 'boolean', description: 'Whether the permission was removed' },
    fileId: { type: 'string', description: 'The ID of the file or folder' },
    done: { type: 'boolean', description: 'Confirmation that the permission was removed' },
  },
}
