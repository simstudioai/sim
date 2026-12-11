import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  MicrosoftWordDownloadResponse,
  MicrosoftWordToolParams,
} from '@/tools/microsoft_word/types'
import { DOCUMENT_METADATA_DETAIL_PROPERTIES } from '@/tools/microsoft_word/utils'
import type { InternalToolConfig } from '@/tools/types'

export const downloadTool: InternalToolConfig<
  MicrosoftWordToolParams,
  MicrosoftWordDownloadResponse
> = {
  id: 'microsoft_word_download',
  name: 'Download Microsoft Word Document',
  description:
    'Download a Microsoft Word (.docx) document from OneDrive or SharePoint and return the original file, for example to attach it to an email.',
  version: '1.0',
  effect: 'read',
  errorExtractor: ErrorExtractorId.MICROSOFT_GRAPH_ERRORS,

  oauth: {
    required: true,
    provider: 'microsoft-word',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Microsoft Graph API',
    },
    documentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The drive item ID of the Word document to download',
    },
    driveId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'The ID of the drive containing the document. Required for SharePoint. If omitted, uses the personal OneDrive.',
    },
  },

  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      documentId: params.documentId,
      driveId: params.driveId,
    }),
  },

  outputs: {
    file: {
      type: 'file',
      description: 'The original .docx document, stored in execution files',
      fileConfig: {
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        extension: 'docx',
      },
    },
    metadata: {
      type: 'object',
      description: 'Metadata for the downloaded document',
      properties: {
        documentId: { type: 'string', description: 'The drive item ID of the document' },
        name: { type: 'string', description: 'The document file name', optional: true },
        mimeType: { type: 'string', description: 'The document MIME type', optional: true },
        webViewLink: {
          type: 'string',
          description: 'Browser URL for opening the document',
          optional: true,
        },
        size: { type: 'number', description: 'Document size in bytes', optional: true },
        createdTime: { type: 'string', description: 'ISO 8601 creation time', optional: true },
        modifiedTime: {
          type: 'string',
          description: 'ISO 8601 last modification time',
          optional: true,
        },
        ...DOCUMENT_METADATA_DETAIL_PROPERTIES,
      },
    },
  },
}
