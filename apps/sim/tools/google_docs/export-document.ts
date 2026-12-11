import type { GoogleDocsExportResponse, GoogleDocsToolParams } from '@/tools/google_docs/types'
import { resolveDocumentId } from '@/tools/google_docs/utils'
import type { InternalToolConfig } from '@/tools/types'

/** Drive export MIME types for a Google Doc, keyed by the format name users pick. */
const EXPORT_MIME_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  txt: 'text/plain',
  markdown: 'text/markdown',
  html: 'text/html',
  epub: 'application/epub+zip',
}

function exportMimeType(format: unknown): string {
  const key = typeof format === 'string' && format.trim() ? format.trim().toLowerCase() : 'pdf'
  const mimeType = EXPORT_MIME_TYPES[key]
  if (!mimeType) {
    throw new Error(`exportFormat must be one of: ${Object.keys(EXPORT_MIME_TYPES).join(', ')}`)
  }
  return mimeType
}

/** Runs on the Google Drive export operation, under the Docs connection's token. */
export const exportDocumentTool: InternalToolConfig<
  GoogleDocsToolParams,
  GoogleDocsExportResponse
> = {
  id: 'google_docs_export',
  name: 'Export Google Docs Document',
  description:
    'Export a Google Docs document as PDF, DOCX, ODT, RTF, plain text, Markdown, HTML, or EPUB and return it as a file. Google limits exports to 10 MB.',
  version: '1.0',
  effect: 'read',
  oauth: {
    required: true,
    provider: 'google-docs',
  },
  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'The access token for the Google Docs API',
    },
    documentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The ID of the document to export',
    },
    exportFormat: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Format to export to: pdf (default), docx, odt, rtf, txt, markdown, html, or epub',
    },
    fileName: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Name for the exported file. When omitted, the document title is used.',
    },
  },
  operation: {
    input: (params) => ({
      accessToken: params.accessToken,
      fileId: resolveDocumentId(params),
      mimeType: exportMimeType(params.exportFormat),
      fileName: params.fileName?.trim() || undefined,
    }),
  },
  outputs: {
    file: {
      type: 'file',
      description: 'The exported document, stored in execution files',
    },
    exportedMimeType: {
      type: 'string',
      description: 'The MIME type the document was exported to',
    },
  },
}
