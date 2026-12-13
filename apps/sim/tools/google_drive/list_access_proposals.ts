import type { GoogleDriveAccessProposal, GoogleDriveToolParams } from '@/tools/google_drive/types'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface GoogleDriveListAccessProposalsParams extends GoogleDriveToolParams {
  fileId: string
  pageSize?: number
  pageToken?: string
}

interface GoogleDriveListAccessProposalsResponse extends ToolResponse {
  output: {
    accessProposals: GoogleDriveAccessProposal[]
    nextPageToken?: string
  }
}

export const listAccessProposalsTool: ToolConfig<
  GoogleDriveListAccessProposalsParams,
  GoogleDriveListAccessProposalsResponse
> = {
  id: 'google_drive_list_access_proposals',
  name: 'List Google Drive Access Requests',
  description:
    'List pending requests for access to a file in Google Drive. Only users who can approve requests may list them',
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
      description: 'The ID of the file to list access requests for',
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Maximum number of access requests to return',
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
        `https://www.googleapis.com/drive/v3/files/${safeUrlPathSegment(params.fileId, 'fileId')}/accessproposals`
      )
      if (params.pageSize) {
        url.searchParams.append('pageSize', String(params.pageSize))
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
        accessProposals: (data.accessProposals ?? []) as GoogleDriveAccessProposal[],
        nextPageToken: data.nextPageToken,
      },
    }
  },

  outputs: {
    accessProposals: {
      type: 'array',
      description: 'Pending access requests on the file',
      items: {
        type: 'object',
        properties: {
          proposalId: { type: 'string', description: 'Access request ID' },
          fileId: { type: 'string', description: 'The file the request is for' },
          requesterEmailAddress: { type: 'string', description: 'Email of the requesting user' },
          recipientEmailAddress: {
            type: 'string',
            description: 'Email of the user who would receive access if approved',
          },
          rolesAndViews: {
            type: 'json',
            description: 'Requested roles (writer, commenter, reader), each with an optional view',
          },
          requestMessage: {
            type: 'string',
            description: 'Message the requester added',
            optional: true,
          },
          createTime: { type: 'string', description: 'When the request was made' },
        },
      },
    },
    nextPageToken: {
      type: 'string',
      description:
        'Page token for the next page of access requests; absent when the end of the list has been reached',
      optional: true,
    },
  },
}
