import { isRecordLike } from '@sim/utils/object'
import type { JiraBulkCreateIssuesParams, JiraBulkCreateIssuesResponse } from '@/tools/jira/types'
import { TIMESTAMP_OUTPUT } from '@/tools/jira/types'
import { parseJiraFieldMap } from '@/tools/jira/utils'
import type { InternalToolConfig } from '@/tools/types'

function parseIssues(value: JiraBulkCreateIssuesParams['issues']): unknown[] {
  let issues: unknown = value
  if (typeof value === 'string') {
    try {
      issues = JSON.parse(value)
    } catch {
      throw new Error('Issues must be a JSON array of issue objects')
    }
  }
  if (!Array.isArray(issues)) throw new Error('Issues must be a JSON array of issue objects')
  return issues.map((issue, index) => {
    if (!isRecordLike(issue)) return issue
    const setFields = Object.fromEntries(
      Object.entries(issue).filter(([, field]) => field !== null)
    )
    try {
      return { ...setFields, customFields: parseJiraFieldMap(issue.customFields) }
    } catch {
      throw new Error(
        `Issue ${index + 1}: customFields must be a JSON object mapping field IDs to values`
      )
    }
  })
}

export const jiraBulkCreateIssuesTool: InternalToolConfig<
  JiraBulkCreateIssuesParams,
  JiraBulkCreateIssuesResponse
> = {
  id: 'jira_bulk_create_issues',
  name: 'Jira Bulk Create Issues',
  description:
    'Create up to 50 issues in a Jira project with one call. Valid issues are created even when others are refused; the refused ones are listed in errors',
  version: '1.0.0',
  effect: 'write',

  oauth: {
    required: true,
    provider: 'jira',
  },

  params: {
    accessToken: {
      type: 'string',
      required: true,
      visibility: 'hidden',
      description: 'OAuth access token for Jira',
    },
    domain: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Your Jira domain (e.g., yourcompany.atlassian.net)',
    },
    projectId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID or key of the project to create the issues in',
    },
    issues: {
      type: 'array',
      required: true,
      visibility: 'user-or-llm',
      description:
        'Issues to create (max: 50). Each needs summary, and can set issueType (name, default: Task), description (text or ADF), assignee and reporter (account IDs), priority (ID or name), parent (issue key), duedate (YYYY-MM-DD), environment, labels, components and fixVersions (arrays of names), and customFields (object of field IDs to Jira values). Any other key is refused',
      items: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Issue summary' },
          issueType: { type: 'string', description: 'Issue type name (default: Task)' },
          description: {
            anyOf: [{ type: 'string' }, { type: 'object' }],
            description: 'Issue description as text or an ADF document',
          },
          assignee: { type: 'string', description: 'Assignee account ID' },
          reporter: { type: 'string', description: 'Reporter account ID' },
          priority: { type: 'string', description: 'Priority ID or name' },
          parent: { type: 'string', description: 'Parent issue or epic key' },
          duedate: { type: 'string', description: 'Due date (YYYY-MM-DD)' },
          environment: { type: 'string', description: 'Environment information' },
          labels: { type: 'array', items: { type: 'string' }, description: 'Label names' },
          components: { type: 'array', items: { type: 'string' }, description: 'Component names' },
          fixVersions: {
            type: 'array',
            items: { type: 'string' },
            description: 'Fix version names',
          },
          customFields: { type: 'object', description: 'Other field IDs mapped to Jira values' },
        },
      },
    },
    cloudId: {
      type: 'string',
      required: false,
      visibility: 'hidden',
      description:
        'Jira Cloud ID for the instance. If not provided, it will be fetched using the domain.',
    },
  },

  operation: {
    input: (params) => ({
      domain: params.domain,
      accessToken: params.accessToken,
      cloudId: params.cloudId,
      projectId: params.projectId,
      issues: parseIssues(params.issues),
    }),
  },

  outputs: {
    ts: TIMESTAMP_OUTPUT,
    issues: {
      type: 'array',
      description: 'Created issues',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Issue ID' },
          key: { type: 'string', description: 'Issue key (e.g., PROJ-123)' },
          self: { type: 'string', description: 'REST API URL for the issue' },
          url: { type: 'string', description: 'URL of the issue in Jira' },
        },
      },
    },
    errors: {
      type: 'array',
      description: 'Issues Jira refused to create',
      items: {
        type: 'object',
        properties: {
          index: { type: 'number', description: 'Position of the issue in the input, from 0' },
          status: { type: 'number', description: 'HTTP status of the refusal', optional: true },
          message: { type: 'string', description: 'Why the issue was refused' },
        },
      },
    },
    createdCount: { type: 'number', description: 'Number of issues created' },
    failedCount: { type: 'number', description: 'Number of issues refused' },
  },
}
