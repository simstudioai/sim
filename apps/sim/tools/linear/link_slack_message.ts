import type {
  LinearLinkedAttachment,
  LinearLinkSlackMessageParams,
  LinearLinkSlackMessageResponse,
} from '@/tools/linear/types'
import { LINKED_ATTACHMENT_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearLinkSlackMessageTool: ToolConfig<
  LinearLinkSlackMessageParams,
  LinearLinkSlackMessageResponse
> = {
  id: 'linear_link_slack_message',
  name: 'Linear Link Slack Message',
  description:
    'Link a Slack message to a Linear issue, optionally syncing its thread with an issue comment thread. Needs the Linear Slack integration.',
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
      description: 'Permalink of the Slack message',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Link title',
    },
    syncToCommentThread: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Sync the Slack thread with a comment thread on the issue',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation LinkSlackMessage($issueId: String!, $url: String!, $title: String, $syncToCommentThread: Boolean) {
            attachmentLinkSlack(issueId: $issueId, url: $url, title: $title, syncToCommentThread: $syncToCommentThread) {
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
        syncToCommentThread: params.syncToCommentThread ?? undefined,
      },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ attachment: LinearLinkedAttachment }>(
      response,
      'attachmentLinkSlack',
      'Linking the Slack message was not successful'
    )
    return { success: true, output: { attachment: result.attachment } }
  },

  outputs: {
    attachment: {
      type: 'object',
      description: 'The linked Slack message',
      properties: LINKED_ATTACHMENT_OUTPUT_PROPERTIES,
    },
  },
}
