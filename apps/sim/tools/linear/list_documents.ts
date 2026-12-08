import type {
  LinearConnection,
  LinearDocument,
  LinearListDocumentsParams,
  LinearListDocumentsResponse,
} from '@/tools/linear/types'
import { DOCUMENT_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import {
  containsText,
  linearFilter,
  linearHeaders,
  linearPage,
  matchesId,
  readLinearField,
} from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListDocumentsTool: ToolConfig<
  LinearListDocumentsParams,
  LinearListDocumentsResponse
> = {
  id: 'linear_list_documents',
  name: 'Linear List Documents',
  description:
    'List Linear documents, optionally filtered by team, project, or title. Use Get Document for the content.',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Only documents attached directly to this team ID. Ignored when a project is given',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only documents in this project ID',
    },
    nameFilter: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Only documents whose title contains this text (case-insensitive)',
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
          query ListDocuments($filter: DocumentFilter, $first: Int, $after: String, $includeArchived: Boolean) {
            documents(filter: $filter, first: $first, after: $after, includeArchived: $includeArchived) {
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
        filter: linearFilter({
          team: params.projectId?.trim() ? undefined : matchesId(params.teamId),
          project: matchesId(params.projectId),
          title: containsText(params.nameFilter),
        }),
        includeArchived: params.includeArchived || false,
        ...linearPage(params),
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearConnection<LinearDocument>>(
      response,
      'documents',
      'Failed to list documents'
    )
    return { success: true, output: { documents: result.nodes, pageInfo: result.pageInfo } }
  },

  outputs: {
    documents: {
      type: 'array',
      description: 'Documents, without their content',
      items: { type: 'object', properties: DOCUMENT_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
