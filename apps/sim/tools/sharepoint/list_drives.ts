import { toArray } from '@sim/utils/object'
import { microsoftGraphUrl } from '@/lib/credentials/microsoft-endpoints'
import type {
  SharepointDrive,
  SharepointListDrivesResponse,
  SharepointToolParams,
} from '@/tools/sharepoint/types'
import {
  assertGraphNextPageUrlForCollection,
  getGraphNextPageUrl,
  graphPathSegment,
  optionalTrim,
} from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listDrivesTool: ToolConfig<SharepointToolParams, SharepointListDrivesResponse> = {
  id: 'sharepoint_list_drives',
  name: 'List SharePoint Document Libraries',
  description: 'List the document libraries (drives) of a SharePoint site',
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
    siteId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The ID of the SharePoint site. Defaults to the root site. Example: contoso.sharepoint.com,guid1,guid2',
    },
    nextPageUrl: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Full @odata.nextLink URL from a previous Microsoft Graph page response',
    },
  },

  request: {
    url: (params) => {
      if (params.nextPageUrl) {
        return assertGraphNextPageUrlForCollection(params.nextPageUrl, ['drives'])
      }
      const siteId = optionalTrim(params.siteId) || 'root'
      return microsoftGraphUrl(
        `/v1.0/sites/${graphPathSegment(siteId, 'siteId')}/drives?$select=id,name,description,driveType,webUrl,createdDateTime,lastModifiedDateTime`
      )
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      Accept: 'application/json',
    }),
  },

  transformResponse: async (response: Response) => {
    const data: Record<string, unknown> = await response.json()
    const values = toArray<Record<string, unknown>>(data.value)
    const drives: SharepointDrive[] = values.map((drive) => ({
      id: drive.id as string,
      name: drive.name as string,
      description: (drive.description as string | undefined) ?? null,
      driveType: drive.driveType as string | undefined,
      webUrl: drive.webUrl as string | undefined,
      createdDateTime: drive.createdDateTime as string | undefined,
      lastModifiedDateTime: drive.lastModifiedDateTime as string | undefined,
    }))
    return {
      success: true,
      output: { drives, nextPageUrl: getGraphNextPageUrl(data) },
    }
  },

  outputs: {
    drives: {
      type: 'array',
      description: 'Document libraries of the site',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The document library (drive) ID' },
          name: { type: 'string', description: 'The library name' },
          description: { type: 'string', description: 'The library description', optional: true },
          driveType: { type: 'string', description: 'Drive type (documentLibrary)' },
          webUrl: { type: 'string', description: 'The URL of the library' },
          createdDateTime: { type: 'string', description: 'When the library was created' },
          lastModifiedDateTime: {
            type: 'string',
            description: 'When the library was last modified',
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
