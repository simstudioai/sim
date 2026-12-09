import type {
  LinearLinkedAttachment,
  LinearLinkUrlParams,
  LinearLinkUrlResponse,
} from '@/tools/linear/types'
import { LINKED_ATTACHMENT_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearLinkUrlTool: ToolConfig<LinearLinkUrlParams, LinearLinkUrlResponse> = {
  id: 'linear_link_url',
  name: 'Linear Link URL',
  description:
    'Link a URL to a Linear issue, with rich details when the workspace has a matching integration (GitHub, GitLab, Zendesk, and others)',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    issueId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Issue ID or identifier (e.g., ENG-123)',
    },
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'URL to link',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Link title',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation LinkUrl($issueId: String!, $url: String!, $title: String) {
            attachmentLinkURL(issueId: $issueId, url: $url, title: $title) {
              success
              attachment {
                id
                title
                subtitle
                url
                sourceType
                createdAt
                updatedAt
                issue { id identifier title }
              }
            }
          }
        `,
      variables: {
        issueId: params.issueId.trim(),
        url: params.url.trim(),
        title: params.title || undefined,
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ attachment: LinearLinkedAttachment }>(
      response,
      'attachmentLinkURL',
      'Linking the URL was not successful'
    )
    return { success: true, output: { attachment: result.attachment } }
  },

  outputs: {
    attachment: {
      type: 'object',
      description: 'The linked attachment',
      properties: LINKED_ATTACHMENT_OUTPUT_PROPERTIES,
    },
  },
}
