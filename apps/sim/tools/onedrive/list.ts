import type {
  MicrosoftGraphDriveItem,
  OneDriveListResponse,
  OneDriveToolParams,
} from '@/tools/onedrive/types'
import {
  DRIVE_ID_PARAM,
  DRIVE_ITEM_SELECT,
  driveItemUrl,
  ONEDRIVE_FILE_OUTPUT_PROPERTIES,
  toOneDriveFile,
} from '@/tools/onedrive/utils'
import { assertGraphNextPageUrl, getGraphNextPageUrl } from '@/tools/sharepoint/utils'
import type { ToolConfig } from '@/tools/types'

export const listTool: ToolConfig<OneDriveToolParams, OneDriveListResponse> = {
  id: 'onedrive_list',
  name: 'List OneDrive Files',
  description: 'List files and folders in OneDrive',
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
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Folder ID to list files from (e.g., "01BYE5RZ6QN3ZWBTUFOFD3GSPGOHDJD36M")',
    },
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Keep only items whose name starts with this text, case-insensitive (e.g., "report", "invoice_2024"). Filters each returned page; follow nextPageToken to check the rest of a large folder',
    },
    orderBy: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'OData $orderby expression to sort results (e.g., "name", "lastModifiedDateTime desc", "size desc")',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Maximum number of items per page (e.g., 10, 50, 100). Graph returns 200 per page by default',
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
      if (pageToken) {
        return assertGraphNextPageUrl(pageToken)
      }

      const url = new URL(`${driveItemUrl(params.driveId, params.folderId, 'folderId')}/children`)

      url.searchParams.append('$select', DRIVE_ITEM_SELECT)

      const orderBy = params.orderBy?.trim()
      if (orderBy) {
        url.searchParams.append('$orderby', orderBy)
      }

      if (params.pageSize) {
        url.searchParams.append('$top', Number(params.pageSize).toString())
      }

      return url.toString()
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response: Response, params?: OneDriveToolParams) => {
    const data = await response.json()
    const items: MicrosoftGraphDriveItem[] = data.value ?? []
    const prefix = params?.query?.trim().toLowerCase()
    const matching = prefix
      ? items.filter((item) => item.name?.toLowerCase().startsWith(prefix))
      : items

    return {
      success: true,
      output: {
        files: matching.map((item) => toOneDriveFile(item)),
        nextPageToken: getGraphNextPageUrl(data),
      },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether files were listed successfully' },
    files: {
      type: 'array',
      description: 'Array of file and folder objects with metadata',
      items: { type: 'object', properties: ONEDRIVE_FILE_OUTPUT_PROPERTIES },
    },
    nextPageToken: {
      type: 'string',
      description: 'Token for retrieving the next page of results (optional)',
    },
  },
}
