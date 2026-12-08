import type {
  LinearSubscribeToIssueParams,
  LinearSubscribeToIssueResponse,
} from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearSubscribeToIssueTool: ToolConfig<
  LinearSubscribeToIssueParams,
  LinearSubscribeToIssueResponse
> = {
  id: 'linear_subscribe_to_issue',
  name: 'Linear Subscribe to Issue',
  description: 'Subscribe a user to updates on a Linear issue',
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
    subscriberId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID to subscribe (default: the connected user)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation SubscribeToIssue($id: String!, $userId: String) {
            issueSubscribe(id: $id, userId: $userId) { success }
          }
        `,
      variables: { id: params.issueId.trim(), userId: params.subscriberId?.trim() || undefined },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'issueSubscribe',
      'Issue subscription was not successful'
    )
    return { success: true, output: { success: result.success, issueId: params?.issueId ?? '' } }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    issueId: { type: 'string', description: 'Issue ID the subscription changed on' },
  },
}
