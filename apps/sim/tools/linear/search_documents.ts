import type {
  LinearConnection,
  LinearDocument,
  LinearSearchDocumentsParams,
  LinearSearchDocumentsResponse,
} from '@/tools/linear/types'
import { DOCUMENT_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearSearchDocumentsTool: ToolConfig<
  LinearSearchDocumentsParams,
  LinearSearchDocumentsResponse
> = {
  id: 'linear_search_documents',
  name: 'Linear Search Documents',
  description: 'Search Linear documents by text and meaning',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    query: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Search text',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team ID to narrow the search to',
    },
    includeArchived: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Include archived documents',
    },
    first: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Number of results to return (default: 50, max: 250)',
    },
    after: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cursor for the next page',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          query SearchDocuments($term: String!, $teamId: String, $first: Int, $after: String, $includeArchived: Boolean) {
            searchDocuments(term: $term, teamId: $teamId, first: $first, after: $after, includeArchived: $includeArchived) {
              nodes {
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
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
      variables: {
        term: params.query,
        teamId: params.teamId?.trim() || undefined,
        includeArchived: params.includeArchived || false,
        ...linearPage(params),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearConnection<LinearDocument>>(
      response,
      'searchDocuments',
      'Failed to search documents'
    )
    return { success: true, output: { documents: result.nodes, pageInfo: result.pageInfo } }
  },

  outputs: {
    documents: {
      type: 'array',
      description: 'Matching documents, without their content',
      items: { type: 'object', properties: DOCUMENT_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
