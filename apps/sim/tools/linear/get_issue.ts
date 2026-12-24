import type { LinearGetIssueParams, LinearGetIssueResponse } from '@/tools/linear/types'
import { ISSUE_EXTENDED_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearGetIssueTool: ToolConfig<LinearGetIssueParams, LinearGetIssueResponse> = {
  id: 'linear_get_issue',
  name: 'Linear Get Issue',
  description: 'Get a single issue by ID from Linear with full details',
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
      description: 'Linear issue ID',
    },
  },

  request: {
    url: 'https://api.linear.app/graphql',
    method: 'POST',
    headers: (params) => {
      if (!params.accessToken) {
        throw new Error('Missing access token for Linear API request')
      }
      return {
        'Content-Type': 'application/json',
        Authorization: linearAuthorizationHeader(params.accessToken),
      }
    },
    body: (params) => ({
      query: `
        query GetIssue($id: String!) {
          issue(id: $id) {
            id
            identifier
            priorityLabel
            branchName
            startedAt
            creator {
              id
              name
              email
            }
            cycle {
              id
              number
              name
            }
            parent {
              id
              title
            }
            projectMilestone {
              id
              name
            }
            title
            description
            priority
            estimate
            url
            dueDate
            createdAt
            updatedAt
            completedAt
            canceledAt
            archivedAt
            trashed
            state {
              id
              name
              type
            }
            assignee {
              id
              name
              email
            }
            team {
              id
              name
            }
            project {
              id
              name
            }
            labels {
              nodes {
                id
                name
                color
              }
            }
          }
        }
      `,
      variables: {
        id: params.issueId,
      },
    }),
  },

  transformResponse: async (response) => {
    const data = await response.json()

    if (data.errors) {
      return {
        success: false,
        error: data.errors[0]?.message || 'Failed to fetch issue',
        output: {},
      }
    }

    const issue = data.data.issue
    return {
      success: true,
      output: {
        issue: {
          id: issue.id,
          identifier: issue.identifier,
          priorityLabel: issue.priorityLabel,
          branchName: issue.branchName,
          startedAt: issue.startedAt,
          creator: issue.creator,
          title: issue.title,
          description: issue.description,
          priority: issue.priority,
          estimate: issue.estimate,
          url: issue.url,
          dueDate: issue.dueDate ?? null,
          createdAt: issue.createdAt,
          updatedAt: issue.updatedAt,
          completedAt: issue.completedAt,
          canceledAt: issue.canceledAt,
          archivedAt: issue.archivedAt,
          trashed: issue.trashed ?? false,
          state: issue.state,
          assignee: issue.assignee,
          teamId: issue.team?.id,
          projectId: issue.project?.id,
          cycleId: issue.cycle?.id,
          cycleNumber: issue.cycle?.number,
          cycleName: issue.cycle?.name,
          parentId: issue.parent?.id,
          parentTitle: issue.parent?.title,
          projectMilestoneId: issue.projectMilestone?.id,
          projectMilestoneName: issue.projectMilestone?.name,
          labels: issue.labels?.nodes || [],
        },
      },
    }
  },

  outputs: {
    issue: {
      type: 'object',
      description: 'The issue with full details',
      properties: {
        ...ISSUE_EXTENDED_OUTPUT_PROPERTIES,
        trashed: { type: 'boolean', description: 'Whether the issue is in the trash' },
      },
    },
  },
}
