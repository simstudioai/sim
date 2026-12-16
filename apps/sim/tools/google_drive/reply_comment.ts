import type { GoogleDriveCommentReply, GoogleDriveToolParams } from '@/tools/google_drive/types'
import {
  COMMENT_REPLY_REQUEST,
  REPLY_OUTPUT_PROPERTIES,
  transformCommentReplyResponse,
} from '@/tools/google_drive/utils'
import type { ToolConfig, ToolResponse } from '@/tools/types'

interface GoogleDriveReplyCommentParams extends GoogleDriveToolParams {
  fileId: string
  commentId: string
  content: string
}

interface GoogleDriveReplyCommentResponse extends ToolResponse {
  output: {
    reply: GoogleDriveCommentReply
  }
}

export const replyCommentTool: ToolConfig<
  GoogleDriveReplyCommentParams,
  GoogleDriveReplyCommentResponse
> = {
  id: 'google_drive_reply_comment',
  name: 'Reply to Google Drive Comment',
  description: 'Reply to a comment on a file in Google Drive',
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
      description: 'The ID of the comment to reply to',
    },
    content: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The plain text content of the reply',
    },
  },

  request: {
    ...COMMENT_REPLY_REQUEST,
    body: (params) => ({ content: params.content }),
  },

  transformResponse: transformCommentReplyResponse,

  outputs: {
    reply: {
      type: 'json',
      description: 'The created reply',
      properties: REPLY_OUTPUT_PROPERTIES,
    },
  },
}
