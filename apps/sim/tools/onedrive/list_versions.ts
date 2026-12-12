import type {
  MicrosoftGraphIdentitySet,
  OneDriveListVersionsResponse,
  OneDriveToolParams,
} from '@/tools/onedrive/types'
import { DRIVE_ID_PARAM, driveItemUrl, requireItemId, toIdentity } from '@/tools/onedrive/utils'
import { assertGraphNextPageUrlForCollection, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

interface MicrosoftGraphDriveItemVersion {
  id: string
  lastModifiedDateTime?: string
  size?: number
  lastModifiedBy?: MicrosoftGraphIdentitySet
}

/**
 * Versions come back newest first; Graph does not support `$orderby` here.
 *
 * @see https://learn.microsoft.com/en-us/graph/api/driveitem-list-versions
 */
export const listVersionsTool: ToolConfig<OneDriveToolParams, OneDriveListVersionsResponse> = {
  id: 'onedrive_list_versions',
  name: 'List OneDrive File Versions',
  description: 'List the previous versions of a OneDrive file, newest first',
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
      description: 'The ID of the file whose versions to list',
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
      if (pageToken) return assertGraphNextPageUrlForCollection(pageToken, ['versions'])
      return `${driveItemUrl(params.driveId, requireItemId(params.fileId))}/versions`
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const versions: MicrosoftGraphDriveItemVersion[] = data.value ?? []

    return {
      success: true,
      output: {
        versions: versions.map((version) => ({
          id: version.id,
          lastModifiedDateTime: version.lastModifiedDateTime ?? null,
          size: version.size ?? null,
          lastModifiedBy: toIdentity(version.lastModifiedBy),
        })),
        nextPageToken: getGraphNextPageUrl(data),
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the versions were listed' },
    versions: {
      type: 'array',
      description: 'File versions, newest first',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Version ID (use it with Restore Version)' },
          lastModifiedDateTime: {
            type: 'string',
            description: 'When this version was saved',
            nullable: true,
          },
          size: { type: 'number', description: 'Size in bytes', nullable: true },
          lastModifiedBy: {
            type: 'object',
            description: 'Identity that saved this version (id, displayName)',
            nullable: true,
          },
        },
      },
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for retrieving the next page of versions',
      optional: true,
    },
  },
}
