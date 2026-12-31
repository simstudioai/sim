import { toArray } from '@sim/utils/object'
import { PERMISSION_OUTPUT_PROPERTIES } from '@/tools/sharepoint/outputs'
import type { SharepointPermissionsResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import {
  assertGraphNextPageUrlForCollection,
  driveItemUrl,
  getGraphNextPageUrl,
  mapPermission,
} from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listPermissionsTool: ToolConfig<SharepointToolParams, SharepointPermissionsResponse> =
  {
    id: 'sharepoint_list_permissions',
    name: 'List SharePoint Permissions',
    description:
      'List who has access to a file or folder in a SharePoint library. Non-owners see only the permissions that apply to them',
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
        description: 'The ID of the file or folder',
      },
      nextPageUrl: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Full @odata.nextLink URL from a previous Microsoft Graph page response',
      },
    },

    request: {
      url: (params) =>
        params.nextPageUrl
          ? assertGraphNextPageUrlForCollection(params.nextPageUrl, ['permissions'])
          : `${driveItemUrl(params.driveId, params.driveItemId)}/permissions`,
      method: 'GET',
      headers: (params) => ({
        Authorization: `Bearer ${params.accessToken}`,
        Accept: 'application/json',
      }),
    },

    transformResponse: async (response: Response) => {
      const data: Record<string, unknown> = await response.json()
      return {
        success: true,
        output: {
          permissions: toArray<Record<string, unknown>>(data.value).map(mapPermission),
          nextPageUrl: getGraphNextPageUrl(data),
        },
      }
    },

    outputs: {
      permissions: {
        type: 'array',
        description: 'Permissions on the item',
        items: { type: 'object', properties: PERMISSION_OUTPUT_PROPERTIES },
      },
      nextPageUrl: {
        type: 'string',
        description: 'Full Microsoft Graph @odata.nextLink URL for the next page of results',
        optional: true,
      },
    },
  }
