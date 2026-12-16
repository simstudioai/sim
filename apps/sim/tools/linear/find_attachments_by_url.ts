import type {
  LinearConnection,
  LinearFindAttachmentsByUrlParams,
  LinearFindAttachmentsByUrlResponse,
  LinearLinkedAttachment,
} from '@/tools/linear/types'
import { LINKED_ATTACHMENT_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearFindAttachmentsByUrlTool: ToolConfig<
  LinearFindAttachmentsByUrlParams,
  LinearFindAttachmentsByUrlResponse
> = {
  id: 'linear_find_attachments_by_url',
  name: 'Linear Find Attachments by URL',
  description:
    'Find the Linear issues a URL is attached to, such as a pull request, support ticket, or Slack message',
  version: '1.0.0',
  effect: 'read',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Attached URL to look up',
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
          query FindAttachmentsByUrl($url: String!, $first: Int, $after: String) {
            attachmentsForURL(url: $url, first: $first, after: $after) {
              nodes {
                id
                title
                subtitle
                url
                sourceType
                createdAt
                updatedAt
                issue { id identifier title }
              }
              pageInfo { hasNextPage endCursor }
            }
          }
        `,
      variables: { url: params.url.trim(), ...linearPage(params) },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<LinearConnection<LinearLinkedAttachment>>(
      response,
      'attachmentsForURL',
      'Failed to find attachments'
    )
    return { success: true, output: { attachments: result.nodes, pageInfo: result.pageInfo } }
  },

  outputs: {
    attachments: {
      type: 'array',
      description: 'Attachments for the URL, each with its issue',
      items: { type: 'object', properties: LINKED_ATTACHMENT_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
