import type {
  SharepointDeletePermissionResponse,
  SharepointToolParams,
} from '@/tools/sharepoint/types'
import { driveItemUrl, graphPathSegment, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const removePermissionTool: ToolConfig<
  SharepointToolParams,
  SharepointDeletePermissionResponse
> = {
  id: 'sharepoint_remove_permission',
  name: 'Remove SharePoint Permission',
  description:
    'Remove a sharing permission or link from a file or folder. Inherited permissions cannot be removed',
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
      description: 'The ID of the file or folder',
    },
    permissionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the permission to remove (from List Permissions)',
    },
  },

  request: {
    url: (params) => {
      const permissionId = optionalTrim(params.permissionId)
      if (!permissionId) throw new Error('permissionId must be provided')
      return `${driveItemUrl(params.driveId, params.driveItemId)}/permissions/${graphPathSegment(permissionId, 'permissionId')}`
    },
    method: 'DELETE',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (_response: Response, params) => ({
    success: true,
    output: { deleted: true, permissionId: params?.permissionId ?? '' },
  }),

  outputs: {
    deleted: { type: 'boolean', description: 'Whether the permission was removed' },
    permissionId: { type: 'string', description: 'The ID of the removed permission' },
  },
}
