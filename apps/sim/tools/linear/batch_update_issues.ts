import {
  ISSUE_FIELDS,
  issueUpdateInput,
  type LinearIssueNode,
  presentIssue,
} from '@/tools/linear/issues'
import type {
  LinearBatchUpdateIssuesParams,
  LinearBatchUpdateIssuesResponse,
} from '@/tools/linear/types'
import { ISSUE_LIST_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { definedUpdateFields, linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearBatchUpdateIssuesTool: ToolConfig<
  LinearBatchUpdateIssuesParams,
  LinearBatchUpdateIssuesResponse
> = {
  id: 'linear_batch_update_issues',
  name: 'Linear Batch Update Issues',
  description: 'Apply the same changes to 1 to 50 Linear issues. If any fails, none is changed.',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    issueIds: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description: 'Array of 1-50 issue IDs (UUIDs) to update',
    },
    title: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New title for every issue',
    },
    description: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'New description for every issue',
    },
    stateId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Workflow state ID to set',
    },
    assigneeId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'User ID to assign',
    },
    priority: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Priority (0=No priority, 1=Urgent, 2=High, 3=Normal, 4=Low)',
    },
    estimate: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Estimate in points',
    },
    labelIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of label IDs to set (replaces all existing labels)',
    },
    addedLabelIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of label IDs to add',
    },
    removedLabelIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of label IDs to remove',
    },
    projectId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project ID to move the issues to',
    },
    projectMilestoneId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Project milestone ID to set',
    },
    cycleId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Cycle ID to set',
    },
    parentId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Parent issue ID to set',
    },
    dueDate: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Due date (YYYY-MM-DD)',
    },
    delegateId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Agent user ID to delegate the issues to',
    },
    snoozedUntilAt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Hide the issues from triage until this time (ISO 8601)',
    },
    addedReleaseIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of release IDs to add',
    },
    removedReleaseIds: {
      type: 'array',
      required: false,
      visibility: 'user-or-llm',
      description: 'Array of release IDs to remove',
    },
    moveToTeamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team ID to move the issues to',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => {
      if (
        !Array.isArray(params.issueIds) ||
        params.issueIds.length < 1 ||
        params.issueIds.length > 50
      )
        throw new Error('Provide between 1 and 50 issue IDs')
      return {
        query: `
          mutation BatchUpdateIssues($ids: [UUID!]!, $input: IssueUpdateInput!) {
            issueBatchUpdate(ids: $ids, input: $input) {
              success
              issues {
                ${ISSUE_FIELDS}
                labels(first: 50) {
                  nodes { id name color }
                }
              }
            }
          }
        `,
        variables: {
          ids: [...new Set(params.issueIds)],
          input: definedUpdateFields(issueUpdateInput(params)),
        },
      }
    },
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ issues: LinearIssueNode[] }>(
      response,
      'issueBatchUpdate',
      'Batch issue update was not successful'
    )
    return { success: true, output: { issues: result.issues.map(presentIssue) } }
  },

  outputs: {
    issues: {
      type: 'array',
      description: 'The updated issues',
      items: { type: 'object', properties: ISSUE_LIST_OUTPUT_PROPERTIES },
    },
  },
}
