import { toArray } from '@sim/utils/object'
import type {
  SharepointListVersionsResponse,
  SharepointToolParams,
  SharepointVersion,
} from '@/tools/sharepoint/types'
import {
  assertGraphNextPageUrlForCollection,
  driveItemUrl,
  getGraphNextPageUrl,
} from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listVersionsTool: ToolConfig<SharepointToolParams, SharepointListVersionsResponse> = {
  id: 'sharepoint_list_versions',
  name: 'List SharePoint File Versions',
  description: 'List the previous versions of a file in a SharePoint library',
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
      description: 'The ID of the file',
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
        ? assertGraphNextPageUrlForCollection(params.nextPageUrl, ['versions'])
        : `${driveItemUrl(params.driveId, params.driveItemId)}/versions`,
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    const versions: SharepointVersion[] = toArray<Record<string, unknown>>(data.value).map(
      (version) => ({
        id: version.id as string,
        lastModifiedDateTime: version.lastModifiedDateTime as string | undefined,
        size: version.size as number | undefined,
        lastModifiedBy: (version.lastModifiedBy as SharepointVersion['lastModifiedBy']) ?? null,
      })
    )
    return { success: true, output: { versions, nextPageUrl: getGraphNextPageUrl(data) } }
  },

  outputs: {
    versions: {
      type: 'array',
      description: 'Versions of the file, newest first',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The version ID (for example 3.0)' },
          lastModifiedDateTime: { type: 'string', description: 'When the version was saved' },
          size: { type: 'number', description: 'Size of the version in bytes', optional: true },
          lastModifiedBy: {
            type: 'object',
            description: 'Identity set of who saved the version',
            optional: true,
          },
        },
      },
    },
    nextPageUrl: {
      type: 'string',
      description: 'Full Microsoft Graph @odata.nextLink URL for the next page of results',
      optional: true,
    },
  },
}
