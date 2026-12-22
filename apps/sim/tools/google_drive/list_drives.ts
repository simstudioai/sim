import type { GoogleDriveSharedDrive, GoogleDriveToolParams } from '@/tools/google_drive/types'
import { SHARED_DRIVE_FIELDS, SHARED_DRIVE_OUTPUT_PROPERTIES } from '@/tools/google_drive/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

interface GoogleDriveListDrivesParams extends GoogleDriveToolParams {
  query?: string
  pageSize?: number
  pageToken?: string
  useDomainAdminAccess?: boolean
}

interface GoogleDriveListDrivesResponse extends ToolResponse {
  output: {
    drives: GoogleDriveSharedDrive[]
    nextPageToken?: string
  }
}

export const listDrivesTool: ToolConfig<
  GoogleDriveListDrivesParams,
  GoogleDriveListDrivesResponse
> = {
  id: 'google_drive_list_drives',
  name: 'List Google Shared Drives',
  description: "List the shared drives the user is a member of, or the domain's shared drives",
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
    query: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: "Shared drive search query (e.g., name contains 'Finance')",
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of shared drives to return (1-100, default 10)',
    },
    pageToken: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'The page token to use for pagination',
    },
    useDomainAdminAccess: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description:
        "List every shared drive in the domain as a domain administrator instead of only the user's",
    },
  },

  request: {
    url: (params) => {
      const url = new URL('https://www.googleapis.com/drive/v3/drives')
      url.searchParams.append('fields', `nextPageToken,drives(${SHARED_DRIVE_FIELDS})`)
      if (params.query?.trim()) {
        url.searchParams.append('q', params.query.trim())
      }
      if (params.pageSize) {
        url.searchParams.append('pageSize', String(params.pageSize))
      }
      if (params.pageToken) {
        url.searchParams.append('pageToken', params.pageToken)
      }
      if (params.useDomainAdminAccess) {
        url.searchParams.append('useDomainAdminAccess', 'true')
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
        drives: (data.drives ?? []) as GoogleDriveSharedDrive[],
        nextPageToken: data.nextPageToken,
      },
    }
  },

  outputs: {
    drives: {
      type: 'array',
      description: 'List of shared drives',
      items: {
        type: 'object',
        properties: SHARED_DRIVE_OUTPUT_PROPERTIES,
      },
    },
    nextPageToken: {
      type: 'string',
      description:
        'Page token for the next page of shared drives; absent when the end of the list has been reached',
      optional: true,
    },
  },
}
