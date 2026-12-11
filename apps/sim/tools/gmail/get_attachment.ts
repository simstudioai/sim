import { AttachmentDownloadBudget } from '@/lib/uploads/utils/attachment-download-budget'
import { GMAIL_API_BASE, readGmailAttachmentBody } from '@/tools/gmail/utils'
import type { ToolConfig, ToolFileData } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

interface GmailGetAttachmentParams {
  accessToken: string
  messageId: string
  attachmentId: string
  fileName?: string
  mimeType?: string
}

interface GmailGetAttachmentResponse {
  success: boolean
  output: {
    file: ToolFileData
    attachmentId: string
    messageId: string
    size: number
  }
}

const DEFAULT_ATTACHMENT_NAME = 'attachment'
const DEFAULT_ATTACHMENT_MIME_TYPE = 'application/octet-stream'

export const gmailGetAttachmentV2Tool: ToolConfig<
  GmailGetAttachmentParams,
  GmailGetAttachmentResponse
> = {
  id: 'gmail_get_attachment_v2',
  name: 'Gmail Get Attachment',
  description:
    'Download a single attachment from a Gmail message by its attachment ID and return it as a file',
  version: '2.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'google-email',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'Access token for Gmail API',
    },
    messageId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the message that carries the attachment',
    },
    attachmentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: "The attachment's ID (messages[].attachments[].attachmentId from Get Thread)",
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'File name to give the downloaded file (Gmail does not return it with the attachment; defaults to "attachment")',
    },
    mimeType: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'MIME type of the file (defaults to application/octet-stream)',
    },
  },

  request: {
    url: (params: GmailGetAttachmentParams) =>
      `${GMAIL_API_BASE}/messages/${safeUrlPathSegment(params.messageId, 'messageId')}/attachments/${safeUrlPathSegment(params.attachmentId, 'attachmentId')}`,
    method: 'GET',
    responseType: 'binary',
    headers: (params: GmailGetAttachmentParams) => ({
      Authorization: `Bearer ${params.accessToken}`,
    }),
  },

  transformResponse: async (response, params, context) => {
    const budget = new AttachmentDownloadBudget({ signal: context?.signal })
    const buffer = await readGmailAttachmentBody(response, budget)
    const name = String(params?.fileName ?? '').trim() || DEFAULT_ATTACHMENT_NAME
    const mimeType = String(params?.mimeType ?? '').trim() || DEFAULT_ATTACHMENT_MIME_TYPE
    return {
      success: true,
      output: {
        file: { name, mimeType, data: buffer, size: buffer.byteLength },
        attachmentId: params?.attachmentId ?? '',
        messageId: params?.messageId ?? '',
        size: buffer.byteLength,
      },
    }
  },

  outputs: {
    file: { type: 'file', description: 'Downloaded attachment stored in execution files' },
    attachmentId: { type: 'string', description: 'Attachment ID' },
    messageId: { type: 'string', description: 'Message ID the attachment belongs to' },
    size: { type: 'number', description: 'Attachment size in bytes' },
  },
}
