import type {
  SharepointRestoreVersionResponse,
  SharepointToolParams,
} from '@/tools/sharepoint/types'
import { driveItemUrl, graphPathSegment, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const restoreVersionTool: ToolConfig<
  SharepointToolParams,
  SharepointRestoreVersionResponse
> = {
  id: 'sharepoint_restore_version',
  name: 'Restore SharePoint File Version',
  description:
    'Restore a previous version of a file in a SharePoint library as the current version',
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
      description: 'The ID of the file',
    },
    versionId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the version to restore (from List Versions). Example: 2.0',
    },
  },

  request: {
    url: (params) => {
      const versionId = optionalTrim(params.versionId)
      if (!versionId) throw new Error('versionId must be provided')
      return `${driveItemUrl(params.driveId, params.driveItemId)}/versions/${graphPathSegment(versionId, 'versionId')}/restoreVersion`
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (_response: Response, params) => ({
    success: true,
    output: {
      restored: true,
      itemId: params?.driveItemId ?? '',
      versionId: params?.versionId ?? '',
    },
  }),

  outputs: {
    restored: { type: 'boolean', description: 'Whether the version was restored' },
    itemId: { type: 'string', description: 'The ID of the file' },
    versionId: { type: 'string', description: 'The ID of the restored version' },
  },
}
