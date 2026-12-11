import type { SharepointCheckResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { driveItemUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const checkOutFileTool: ToolConfig<SharepointToolParams, SharepointCheckResponse> = {
  id: 'sharepoint_check_out_file',
  name: 'Check Out SharePoint File',
  description:
    'Check out a file in a SharePoint library so others cannot edit it until it is checked in',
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
      description: 'The ID of the file to check out',
    },
  },

  request: {
    url: (params) => `${driveItemUrl(params.driveId, params.driveItemId)}/checkout`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (_response: Response, params) => ({
    success: true,
    output: { itemId: params?.driveItemId ?? '', checkedOut: true },
  }),

  outputs: {
    itemId: { type: 'string', description: 'The ID of the file' },
    checkedOut: { type: 'boolean', description: 'Whether the file is now checked out' },
  },
}
