import type { LinearDeleteDocumentParams, LinearDeleteDocumentResponse } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearDeleteDocumentTool: ToolConfig<
  LinearDeleteDocumentParams,
  LinearDeleteDocumentResponse
> = {
  id: 'linear_delete_document',
  name: 'Linear Delete Document',
  description: 'Move a Linear document and its pages to the trash',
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
      description: 'Document ID to delete',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation DeleteDocument($id: String!) {
            documentDelete(id: $id) { success }
          }
        `,
      variables: { id: params.documentId.trim() },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'documentDelete',
      'Document deletion was not successful'
    )
    return {
      success: true,
      output: { success: result.success, documentId: params?.documentId.trim() ?? '' },
    }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    documentId: { type: 'string', description: 'ID of the deleted document' },
  },
}
