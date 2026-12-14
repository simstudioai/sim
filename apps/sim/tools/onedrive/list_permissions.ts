import type { OneDrivePermissionsResponse, OneDriveToolParams } from '@/tools/onedrive/types'
import {
  DRIVE_ID_PARAM,
  driveItemUrl,
  ONEDRIVE_PERMISSION_OUTPUT_PROPERTIES,
  requireItemId,
  toOneDrivePermission,
} from '@/tools/onedrive/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

/**
 * A caller who does not own the item only sees the permissions that apply to them.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-list-permissions
 */
export const listPermissionsTool: ToolConfig<OneDriveToolParams, OneDrivePermissionsResponse> = {
  id: 'onedrive_list_permissions',
  name: 'List OneDrive Permissions',
  description: 'List who has access to a OneDrive file or folder, including sharing links',
  version: '1.0',
  effect: 'read',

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
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        "Continuation URL from a previous response's nextPageToken, used to fetch the next page",
    },
  },

  request: {
    url: (params) => {
      const pageToken = params.pageToken?.trim()
      if (pageToken) return assertGraphNextPageUrlForCollection(pageToken, ['permissions'])
      return `${driveItemUrl(params.driveId, requireItemId(params.fileId))}/permissions`
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        permissions: (data.value ?? []).map(toOneDrivePermission),
        nextPageToken: getGraphNextPageUrl(data),
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the permissions were listed' },
    permissions: {
      type: 'array',
      description: 'Permissions on the item',
      items: { type: 'object', properties: ONEDRIVE_PERMISSION_OUTPUT_PROPERTIES },
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for retrieving the next page of permissions',
      optional: true,
    },
  },
}
