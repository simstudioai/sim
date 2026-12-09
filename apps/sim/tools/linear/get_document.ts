import type {
  LinearDocument,
  LinearGetDocumentParams,
  LinearGetDocumentResponse,
} from '@/tools/linear/types'
import { DOCUMENT_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetDocumentTool: ToolConfig<LinearGetDocumentParams, LinearGetDocumentResponse> =
  {
    id: 'linear_get_document',
    name: 'Linear Get Document',
    description: 'Get a Linear document with its Markdown content',
    version: '1.0.0',
    effect: 'read',

    oauth: {
      required: true,
      provider: 'linear',
    },

    params: {
      documentId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Document ID (UUID) or the slug ID from its URL',
      },
    },

    request: {
      url: 'https://api.linear.app/graphql',
      method: 'POST',
      headers: linearHeaders,
      body: (params) => ({
        query: `
          query GetDocument($id: String!) {
            document(id: $id) {
              id
              title
              slugId
              url
              icon
              createdAt
              updatedAt
              archivedAt
              creator { id name }
              project { id name }
              team { id name }
              issue { id identifier title }
              content
            }
          }
        `,
        variables: { id: params.documentId.trim() },
      }),
    },

    transformResponse: async (response) => {
      const result = await readLinearField<LinearDocument>(
        response,
        'document',
        'Document not found'
      )
      return { success: true, output: { document: result } }
    },

    outputs: {
      document: {
        type: 'object',
        description: 'The document',
        properties: DOCUMENT_DETAIL_OUTPUT_PROPERTIES,
      },
    },
  }
