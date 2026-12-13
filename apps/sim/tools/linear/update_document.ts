import type {
  LinearDocument,
  LinearUpdateDocumentParams,
  LinearUpdateDocumentResponse,
} from '@/tools/linear/types'
import { DOCUMENT_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedUpdateFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUpdateDocumentTool: ToolConfig<
  LinearUpdateDocumentParams,
  LinearUpdateDocumentResponse
> = {
  id: 'linear_update_document',
  name: 'Linear Update Document',
  description:
    'Update the title, content, or icon of a Linear document, or move it to another project',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    documentId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Document ID (UUID) or slug ID to update',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New title',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New Markdown content. Replaces the whole document body',
    },
    icon: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New emoji or Linear icon name',
    },
    moveToProjectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project ID to move the document to',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation UpdateDocument($id: String!, $input: DocumentUpdateInput!) {
            documentUpdate(id: $id, input: $input) {
              success
              document {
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
          }
        `,
      variables: {
        id: params.documentId.trim(),
        input: definedUpdateFields({
          title: params.title,
          content: params.content,
          icon: params.icon,
          projectId: params.moveToProjectId,
        }),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ document: LinearDocument }>(
      response,
      'documentUpdate',
      'Document update was not successful'
    )
    return { success: true, output: { document: result.document } }
  },

  outputs: {
    document: {
      type: 'object',
      description: 'The updated document',
      properties: DOCUMENT_DETAIL_OUTPUT_PROPERTIES,
    },
  },
}
