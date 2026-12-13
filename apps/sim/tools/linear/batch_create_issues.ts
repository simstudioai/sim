import {
  batchIssueInputs,
  ISSUE_FIELDS,
  type LinearIssueNode,
  presentIssue,
} from '@/tools/linear/issues'
import type {
  LinearBatchCreateIssuesParams,
  LinearBatchCreateIssuesResponse,
} from '@/tools/linear/types'
import { ISSUE_LIST_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearHeaders, readLinearField } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearBatchCreateIssuesTool: ToolConfig<
  LinearBatchCreateIssuesParams,
  LinearBatchCreateIssuesResponse
> = {
  id: 'linear_batch_create_issues',
  name: 'Linear Batch Create Issues',
  description: 'Create 1 to 50 Linear issues in one call. If any fails, none is created.',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'linear',
  },

  params: {
    issues: {
      type: 'json',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Array of 1-50 issues. Each needs a title, and accepts teamId (defaults to the Team ID below), description, projectId, stateId, assigneeId, priority, estimate, labelIds, cycleId, parentId, dueDate, subscriberIds, projectMilestoneId, delegateId, templateId, and releaseIds',
    },
    teamId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Team ID for issues that do not set their own teamId',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: linearHeaders,
    body: (params) => ({
      query: `
          mutation BatchCreateIssues($input: IssueBatchCreateInput!) {
            issueBatchCreate(input: $input) {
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
      variables: { input: { issues: batchIssueInputs(params) } },
    }),
  },

  transformResponse: async (response) => {
    const result = await readLinearField<{ issues: LinearIssueNode[] }>(
      response,
      'issueBatchCreate',
      'Batch issue creation was not successful'
    )
    return { success: true, output: { issues: result.issues.map(presentIssue) } }
  },

  outputs: {
    issues: {
      type: 'array',
      description: 'The created issues',
      items: { type: 'object', properties: ISSUE_LIST_OUTPUT_PROPERTIES },
    },
  },
}
