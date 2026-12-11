import { toArray } from '@sim/utils/object'
import { DRIVE_ITEM_OUTPUT_PROPERTIES } from '@/tools/sharepoint/outputs'
import type { SharepointDriveItemsResponse, SharepointToolParams } from '@/tools/sharepoint/types'
import {
  assertGraphNextPageUrlForCollection,
  driveUrl,
  escapeODataString,
  getGraphNextPageUrl,
  mapDriveItem,
  optionalInteger,
  optionalTrim,
} from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const searchFilesTool: ToolConfig<SharepointToolParams, SharepointDriveItemsResponse> = {
  id: 'sharepoint_search_files',
  name: 'Search SharePoint Library',
  description:
    'Search one SharePoint document library for files and folders by name, metadata and content',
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
      description: 'The ID of the document library (drive) to search. Example: b!abc123def456',
    },
    searchText: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Text to search for. Example: quarterly report',
    },
    top: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of items per page (1-999)',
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
        return assertGraphNextPageUrlForCollection(params.nextPageUrl, ['search'])
      }
      const query = optionalTrim(params.searchText)
      if (!query) throw new Error('searchText must be provided')
      const top = optionalInteger(params.top, 'top', { min: 1, max: 999 })
      return `${driveUrl(params.driveId)}/root/search(q='${encodeURIComponent(escapeODataString(query))}')${top ? `?$top=${top}` : ''}`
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
    return {
      success: true,
      output: { items: values.map(mapDriveItem), nextPageUrl: getGraphNextPageUrl(data) },
    }
  },

  outputs: {
    items: {
      type: 'array',
      description: 'Matching files and folders',
      items: { type: 'object', properties: DRIVE_ITEM_OUTPUT_PROPERTIES },
    },
    nextPageUrl: {
      type: 'string',
      description: 'Full Microsoft Graph @odata.nextLink URL for the next page of results',
      optional: true,
    },
  },
}
