import { toBooleanFromInput } from '@sim/utils/coerce'
import type { SharepointCheckResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import { driveItemUrl, optionalTrim } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const checkInFileTool: ToolConfig<SharepointToolParams, SharepointCheckResponse> = {
  id: 'sharepoint_check_in_file',
  name: 'Check In SharePoint File',
  description: 'Check in a checked-out file in a SharePoint library so others can see and edit it',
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
      description: 'The ID of the file to check in',
    },
    comment: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Check-in comment saved with the new version',
    },
    publish: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Check in as a published (major) version. Defaults to false',
    },
  },

  request: {
    url: (params) => `${driveItemUrl(params.driveId, params.driveItemId)}/checkin`,
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
    body: (params) => {
      const comment = optionalTrim(params.comment)
      return {
        ...(comment ? { comment } : {}),
        ...(toBooleanFromInput(params.publish) ? { checkInAs: 'published' } : {}),
      }
    },
  },

  transformResponse: async (_response: Response, params) => ({
    success: true,
    output: { itemId: params?.driveItemId ?? '', checkedOut: false },
  }),

  outputs: {
    itemId: { type: 'string', description: 'The ID of the file' },
    checkedOut: { type: 'boolean', description: 'Whether the file is still checked out (false)' },
  },
}
