import { dryRunId } from '@/tools/dry-run'
import { issueCreateInput } from '@/tools/linear/issues'
import type { LinearCreateIssueParams, LinearCreateIssueResponse } from '@/tools/linear/types'
import { ISSUE_EXTENDED_OUTPUT_PROPERTIES } from '@/tools/linear/types'
import { linearAuthorizationHeader } from '@/tools/linear/utils'
import type { ToolConfig } from '@/tools/types'

export const linearCreateIssueTool: ToolConfig<LinearCreateIssueParams, LinearCreateIssueResponse> =
  {
    id: 'linear_create_issue',
    name: 'Linear Issue Writer',
    description: 'Create a new issue in Linear',
    version: '1.0.0',
    effect: 'write',

    oauth: {
      required: true,
      provider: 'linear',
    },

    params: {
      teamId: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Linear team ID (UUID format) where the issue will be created',
      },
      projectId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Linear project ID (UUID format) to associate with the issue',
      },
      title: {
        type: 'string',
        required: true,
        visibility: 'user-or-llm',
        description: 'Issue title',
      },
      description: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Issue description',
      },
      stateId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Workflow state ID (status)',
      },
      assigneeId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'User ID to assign the issue to',
      },
      priority: {
        type: 'number',
        required: false,
        visibility: 'user-or-llm',
        description: 'Priority (0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low)',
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
        description: 'Array of label IDs to set on the issue',
      },
      cycleId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Cycle ID to assign the issue to',
      },
      parentId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Parent issue ID (for creating sub-issues)',
      },
      dueDate: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Due date in ISO 8601 format (date only: YYYY-MM-DD)',
      },
      subscriberIds: {
        type: 'array',
        required: false,
        visibility: 'user-or-llm',
        description: 'Array of user IDs to subscribe to the issue',
      },
      projectMilestoneId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Project milestone ID to associate with the issue',
      },
      delegateId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Agent user ID to delegate the issue to',
      },
      templateId: {
        type: 'string',
        required: false,
        visibility: 'user-or-llm',
        description: 'Issue template ID to apply. Other values override the template',
      },
      releaseIds: {
        type: 'array',
        required: false,
        visibility: 'user-or-llm',
        description: 'Array of release IDs to associate with the issue',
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
      body: (params) => {
        const input = issueCreateInput(params)
        return {
          query: `
        mutation CreateIssue($input: IssueCreateInput!) {
          issueCreate(input: $input) {
            success
            issue {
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
              team { id }
              project { id }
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
              labels {
                nodes {
                  id
                  name
                  color
                }
              }
            }
          }
        }
      `,
          variables: {
            input,
          },
        }
      },
    },

    /**
     * A dry run's placeholder holds the fields the call sets on the issue it creates; its id, URL,
     * times, and the state, assignee, labels, subscribers and releases Linear resolves from
     * ids stay placeholders, as does what a template adds.
     */
    dryRunOutput: (params) => {
      const {
        stateId,
        assigneeId,
        delegateId,
        templateId,
        labelIds,
        subscriberIds,
        releaseIds,
        ...fields
      } = issueCreateInput(params)
      return { issue: { id: dryRunId('issue'), ...fields } }
    },

    transformResponse: async (response) => {
      const data = await response.json()

      if (data.errors) {
        return {
          success: false,
          error: data.errors[0]?.message || 'Failed to create issue',
          output: {},
        }
      }

      const result = data.data?.issueCreate
      if (!result?.success || !result.issue) {
        return {
          success: false,
          error: 'Issue creation was not successful',
          output: {},
        }
      }

      const issue = result.issue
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
            dueDate: issue.dueDate,
            createdAt: issue.createdAt,
            updatedAt: issue.updatedAt,
            completedAt: issue.completedAt,
            canceledAt: issue.canceledAt,
            archivedAt: issue.archivedAt,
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
        description: 'The created issue with all its properties',
        properties: ISSUE_EXTENDED_OUTPUT_PROPERTIES,
      },
    },
  }
