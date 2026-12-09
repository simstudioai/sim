import type {
  LinearCreateDocumentParams,
  LinearCreateDocumentResponse,
  LinearDocument,
} from '@/tools/linear/types'
import { DOCUMENT_DETAIL_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearCreateDocumentTool: ToolConfig<
  LinearCreateDocumentParams,
  LinearCreateDocumentResponse
> = {
  id: 'linear_create_document',
  name: 'Linear Create Document',
  description:
    'Create a Linear document in a project, team, issue, or release, or as a page under another document',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    title: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Document title',
    },
    content: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Document content in Markdown',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Project ID to create the document in. Provide exactly one parent: project, team, issue, release, or parent document',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Team ID to create the document in. Ignored when a project, issue, release, or parent document is given',
    },
    issueId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Issue ID or identifier (e.g., ENG-123) to create the document in',
    },
    releaseId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Release ID to create the document in',
    },
    parentDocumentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Document ID to create this document under, as a page',
    },
    icon: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Emoji or Linear icon name',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => {
      const parent = definedFields({
        projectId: params.projectId?.trim(),
        issueId: params.issueId?.trim(),
        releaseId: params.releaseId?.trim(),
        parentDocumentId: params.parentDocumentId?.trim(),
      })
      const parentCount = Object.keys(parent).length
      if (parentCount > 1)
        throw new Error(
          'A Linear document can have only one parent: project, issue, release, or document'
        )
      if (parentCount === 0 && !params.teamId?.trim())
        throw new Error(
          'A Linear document needs a project, team, issue, release, or parent document'
        )
      return {
        query: `
          mutation CreateDocument($input: DocumentCreateInput!) {
            documentCreate(input: $input) {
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
          input: definedFields({
            title: params.title,
            content: params.content,
            icon: params.icon,
            ...(parentCount === 0 ? { teamId: params.teamId?.trim() } : parent),
          }),
        },
      }
    },
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ document: LinearDocument }>(
      response,
      'documentCreate',
      'Document creation was not successful'
    )
    return { success: true, output: { document: result.document } }
  },

  outputs: {
    document: {
      type: 'object',
      description: 'The created document',
      properties: DOCUMENT_DETAIL_OUTPUT_PROPERTIES,
    },
  },
}
