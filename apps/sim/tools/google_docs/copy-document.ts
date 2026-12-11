import type { GoogleDocsCopyResponse, GoogleDocsToolParams } from '@/tools/google_docs/types'
import { jsonAuthHeaders, resolveDocumentId } from '@/tools/google_docs/utils'
import type { ToolConfig } from '@/tools/types'

export const copyDocumentTool: ToolConfig<GoogleDocsToolParams, GoogleDocsCopyResponse> = {
  id: 'google_docs_copy',
  name: 'Copy Google Docs Document',
  description:
    'Copy a Google Docs document, such as a template, into a new document. Fill the copy in with Find & Replace Text, then export it.',
  version: '1.0',
  effect: 'write',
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
      description: 'The ID of the document to copy',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Title of the copy. When omitted, Google names it "Copy of <original title>".',
    },
    folderId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'ID of the Drive folder to put the copy in. When omitted, the copy goes in the same folder as the original.',
    },
  },
  request: {
    url: (params) => {
      const url = new URL(
        `https://www.googleapis.com/drive/v3/files/${resolveDocumentId(params)}/copy`
      )
      url.searchParams.set('fields', 'id,name,mimeType,webViewLink')
      url.searchParams.set('supportsAllDrives', 'true')
      return url.toString()
    },
    method: 'POST',
    headers: jsonAuthHeaders,
    body: (params) => {
      const title = params.title?.trim()
      const folderId = params.folderId?.trim()
      return {
        ...(title ? { name: title } : {}),
        ...(folderId ? { parents: [folderId] } : {}),
      }
    },
  },

  transformResponse: async (response: Response) => {
    const data = await response.json()
    const documentId: string = data.id ?? ''

    return {
      success: true,
      output: {
        metadata: {
          documentId,
          title: data.name ?? '',
          mimeType: data.mimeType ?? 'application/vnd.google-apps.document',
          url: data.webViewLink ?? `https://docs.google.com/document/d/${documentId}/edit`,
        },
      },
    }
  },

  outputs: {
    metadata: {
      type: 'json',
      description: 'The new document: its ID, title, MIME type, and URL',
      properties: {
        documentId: { type: 'string', description: 'Google Docs document ID of the copy' },
        title: { type: 'string', description: 'Title of the copy' },
        mimeType: { type: 'string', description: 'Document MIME type' },
        url: { type: 'string', description: 'URL to open the copy' },
      },
    },
  },
}
