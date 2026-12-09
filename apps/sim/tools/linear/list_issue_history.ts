import type {
  LinearConnection,
  LinearIssueHistoryEntry,
  LinearListIssueHistoryParams,
  LinearListIssueHistoryResponse,
} from '@/tools/linear/types'
import { ISSUE_HISTORY_OUTPUT_PROPERTIES, PAGE_INFO_OUTPUT } from '@/tools/linear/types'
import { linearHeaders, linearPage, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearListIssueHistoryTool: ToolConfig<
  LinearListIssueHistoryParams,
  LinearListIssueHistoryResponse
> = {
  id: 'linear_list_issue_history',
  name: 'Linear List Issue History',
  description:
    'List the change history of a Linear issue: status, assignee, priority, project, cycle, label, and title changes',
  version: '1.0.0',
  effect: 'read',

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
          query ListIssueHistory($id: String!, $first: Int, $after: String) {
            issue(id: $id) {
              history(first: $first, after: $after) {
                nodes {
                  id
                  createdAt
                  actor { id name }
                  fromState { id name type }
                  toState { id name type }
                  fromAssignee { id name }
                  toAssignee { id name }
                  fromProject { id name }
                  toProject { id name }
                  fromCycle { id number name }
                  toCycle { id number name }
                  fromPriority
                  toPriority
                  fromEstimate
                  toEstimate
                  fromDueDate
                  toDueDate
                  fromTitle
                  toTitle
                  addedLabelIds
                  removedLabelIds
                  updatedDescription
                  archived
                }
                pageInfo { hasNextPage endCursor }
              }
            }
          }
        `,
      variables: { id: params.issueId.trim(), ...linearPage(params) },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ history: LinearConnection<LinearIssueHistoryEntry> }>(
      response,
      'issue',
      'Issue not found'
    )
    return {
      success: true,
      output: { history: result.history.nodes, pageInfo: result.history.pageInfo },
    }
  },

  outputs: {
    history: {
      type: 'array',
      description: 'History entries. A change fills its from/to fields; the rest are null',
      items: { type: 'object', properties: ISSUE_HISTORY_OUTPUT_PROPERTIES },
    },
    pageInfo: PAGE_INFO_OUTPUT,
  },
}
