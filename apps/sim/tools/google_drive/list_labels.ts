import type { GoogleDriveLabel, GoogleDriveToolParams } from '@/tools/google_drive/types'
import { LABEL_OUTPUT_PROPERTIES } from '@/tools/google_drive/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface GoogleDriveListLabelsParams extends GoogleDriveToolParams {
  fileId: string
  maxResults?: number
  pageToken?: string
}

interface GoogleDriveListLabelsResponse extends ToolResponse {
  output: {
    labels: GoogleDriveLabel[]
    nextPageToken?: string
  }
}

export const listLabelsTool: ToolConfig<
  GoogleDriveListLabelsParams,
  GoogleDriveListLabelsResponse
> = {
  id: 'google_drive_list_labels',
  name: 'List Google Drive File Labels',
  description: 'List the labels applied to a file in Google Drive, with their field values',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'google-drive',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token',
    },
    fileId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the file to list labels for',
    },
    maxResults: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of labels to return per page (default 100)',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The page token to use for pagination',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(
        `https://www.googleapis.com/drive/v3/files/${safeUrlPathSegment(params.fileId, 'fileId')}/listLabels`
      )
      if (params.maxResults) {
        url.searchParams.append('maxResults', String(params.maxResults))
      }
      if (params.pageToken) {
        url.searchParams.append('pageToken', params.pageToken)
      }
      return url.toString()
    },
    method: 'GET',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    return {
      success: true,
      output: {
        labels: (data.labels ?? []) as GoogleDriveLabel[],
        nextPageToken: data.nextPageToken,
      },
    }
  },

  outputs: {
    labels: {
      type: 'array',
      description: 'Labels applied to the file',
      items: {
        type: 'object',
        properties: LABEL_OUTPUT_PROPERTIES,
      },
    },
    nextPageToken: {
      type: 'string',
      description:
        'Page token for the next page of labels; absent when the end of the list has been reached',
      optional: true,
    },
  },
}
