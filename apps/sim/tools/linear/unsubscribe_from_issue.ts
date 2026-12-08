import type {
  LinearUnsubscribeFromIssueParams,
  LinearUnsubscribeFromIssueResponse,
} from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearUnsubscribeFromIssueTool: ToolConfig<
  LinearUnsubscribeFromIssueParams,
  LinearUnsubscribeFromIssueResponse
> = {
  id: 'linear_unsubscribe_from_issue',
  name: 'Linear Unsubscribe from Issue',
  description: 'Remove a user from the subscribers of a Linear issue',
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
      description: 'User ID to unsubscribe (default: the connected user)',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation UnsubscribeFromIssue($id: String!, $userId: String) {
            issueUnsubscribe(id: $id, userId: $userId) { success }
          }
        `,
      variables: { id: params.issueId.trim(), userId: params.subscriberId?.trim() || undefined },
    }),
  },

  transformResponse: async (response, params) => {
    const result = await readLinearField<{ success: boolean }>(
      response,
      'issueUnsubscribe',
      'Issue unsubscription was not successful'
    )
    return { success: true, output: { success: result.success, issueId: params?.issueId ?? '' } }
  },

  outputs: {
    success: { type: 'boolean', description: 'Whether the operation succeeded' },
    issueId: { type: 'string', description: 'Issue ID the subscription changed on' },
  },
}
