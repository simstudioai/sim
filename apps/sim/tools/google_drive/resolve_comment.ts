import type { GoogleDriveCommentReply, GoogleDriveToolParams } from '@/tools/google_drive/types'
import { ALL_REPLY_FIELDS, REPLY_OUTPUT_PROPERTIES } from '@/tools/google_drive/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface GoogleDriveResolveCommentParams extends GoogleDriveToolParams {
  fileId: string
  commentId: string
  content?: string
}

interface GoogleDriveResolveCommentResponse extends ToolResponse {
  output: {
    reply: GoogleDriveCommentReply
  }
}

export const resolveCommentTool: ToolConfig<
  GoogleDriveResolveCommentParams,
  GoogleDriveResolveCommentResponse
> = {
  id: 'google_drive_resolve_comment',
  name: 'Resolve Google Drive Comment',
  description: 'Resolve a comment on a file in Google Drive, optionally with a closing reply',
  version: '1.0.0',
  effect: 'write',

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
      description: 'The ID of the file the comment belongs to',
    },
    commentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the comment to resolve',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Optional plain text reply posted with the resolution',
    },
  },

  request: {
    url: (params) => {
      const url = new URL(
        `https://www.googleapis.com/drive/v3/files/${safeUrlPathSegment(params.fileId, 'fileId')}/comments/${safeUrlPathSegment(params.commentId, 'commentId')}/replies`
      )
      url.searchParams.append('fields', ALL_REPLY_FIELDS)
      return url.toString()
    },
    method: 'POST',
    headers: (params) => ({
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }),
    body: (params) => {
      const body: Record<string, unknown> = { action: 'resolve' }
      if (params.content?.trim()) {
        body.content = params.content
      }
      return body
    },
  },

  transformResponse: async (response: Response) => {
    const data = (await response.json()) as GoogleDriveCommentReply
    return {
      success: true,
      output: {
        reply: data,
      },
    }
  },

  outputs: {
    reply: {
      type: 'json',
      description: 'The reply that resolved the comment',
      properties: REPLY_OUTPUT_PROPERTIES,
    },
  },
}
