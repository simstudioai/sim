import type {
  FreshserviceDownloadAttachmentParams,
  FreshserviceFileResponse,
} from '@/tools/freshservice/types'
import {
  FRESHSERVICE_AUTH_PARAMS,
  FRESHSERVICE_ERROR_EXTRACTOR,
  FRESHSERVICE_OAUTH,
  FRESHSERVICE_READ,
  freshserviceHeaders,
  freshserviceId,
  freshserviceUrl,
} from '@/tools/freshservice/utils'
import { contentDispositionFileName } from '@/tools/shared/headers'
import type { ToolConfig } from '@/tools/types'

/** The name the server gave the file, without any folders. */
function sentFileName(response: Response): string | undefined {
  const name = contentDispositionFileName(response.headers.get('content-disposition'))
  return name?.split(/[\\/]/).pop()?.trim()
}

export const freshserviceDownloadAttachmentTool: ToolConfig<
  FreshserviceDownloadAttachmentParams,
  FreshserviceFileResponse
> = {
  id: 'freshservice_download_attachment',
  name: 'Freshservice Download Attachment',
  description:
    'Download a file attached to a ticket, problem, change, release, solution article or asset.',
  version: '1.0.0',
  effect: 'read',
  oauth: FRESHSERVICE_OAUTH,
  errorExtractor: FRESHSERVICE_ERROR_EXTRACTOR,
  params: {
    ...FRESHSERVICE_AUTH_PARAMS,
    attachmentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Attachment ID',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name for the downloaded file',
    },
  },
  request: {
    ...FRESHSERVICE_READ,
    url: (params) =>
      freshserviceUrl(
        params.domain,
        `/attachments/${freshserviceId(params.attachmentId, 'attachmentId')}`
      ),
    headers: (params) => ({ ...freshserviceHeaders(params), Accept: '*/*' }),
    responseType: 'binary',
  },
  transformResponse: async (response, params) => {
    const data = Buffer.from(await response.arrayBuffer())
    return {
      success: true,
      output: {
        file: {
          name:
            params?.fileName?.trim() ||
            sentFileName(response) ||
            `attachment-${params?.attachmentId}`,
          mimeType: response.headers.get('content-type') || 'application/octet-stream',
          data,
          size: data.length,
        },
      },
    }
  },
  outputs: {
    file: { type: 'file', description: 'The downloaded file' },
  },
}
