import type { GoogleDriveCommentReply, GoogleDriveToolParams } from '@/tools/google_drive/types'
import {
  COMMENT_REPLY_REQUEST,
  REPLY_OUTPUT_PROPERTIES,
  transformCommentReplyResponse,
} from '@/tools/google_drive/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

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
    ...COMMENT_REPLY_REQUEST,
    body: (params) => {
      const body: Record<string, unknown> = { action: 'resolve' }
      if (params.content?.trim()) {
        body.content = params.content
      }
      return body
    },
  },

  transformResponse: transformCommentReplyResponse,

  outputs: {
    reply: {
      type: 'json',
      description: 'The reply that resolved the comment',
      properties: REPLY_OUTPUT_PROPERTIES,
    },
  },
}
