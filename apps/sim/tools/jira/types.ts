import type { UserFile } from '@/executor/types'
import type { OutputProperty, ToolResponse } from '@/tools/types'

/**
 * Shared output property constants for Jira tools.
 * Based on Jira Cloud REST API v3 response schemas:
 * @see https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/
 * @see https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/
 * @see https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-comments/
 * @see https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-worklogs/
 */

/**
 * User object properties shared across issues, comments, and worklogs.
 * Based on Jira API v3 user structure (accountId-based).
 */
export const USER_OUTPUT_PROPERTIES = {
  accountId: { type: 'string', description: 'Atlassian account ID of the user' },
  displayName: { type: 'string', description: 'Display name of the user' },
  active: { type: 'boolean', description: 'Whether the user account is active', optional: true },
  emailAddress: { type: 'string', description: 'Email address of the user', optional: true },
  accountType: {
    type: 'string',
    description: 'Type of account (e.g., atlassian, app, customer)',
    optional: true,
  },
  avatarUrl: {
    type: 'string',
    description: 'URL to the user avatar (48x48)',
    optional: true,
  },
  timeZone: { type: 'string', description: 'User timezone', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * User object output definition.
 */
export const USER_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Jira user object',
  properties: USER_OUTPUT_PROPERTIES,
}

/**
 * Status object properties from Jira API v3.
 * Based on IssueBean.fields.status structure.
 */
export const STATUS_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Status ID' },
  name: { type: 'string', description: 'Status name (e.g., Open, In Progress, Done)' },
  description: { type: 'string', description: 'Status description', optional: true },
  statusCategory: {
    type: 'object',
    description: 'Status category grouping',
    properties: {
      id: { type: 'number', description: 'Status category ID' },
      key: {
        type: 'string',
        description: 'Status category key (e.g., new, indeterminate, done)',
      },
      name: {
        type: 'string',
        description: 'Status category name (e.g., To Do, In Progress, Done)',
      },
      colorName: {
        type: 'string',
        description: 'Status category color (e.g., blue-gray, yellow, green)',
      },
    },
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Issue type object properties from Jira API v3.
 * Based on IssueBean.fields.issuetype structure.
 */
export const ISSUE_TYPE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Issue type ID' },
  name: { type: 'string', description: 'Issue type name (e.g., Task, Bug, Story, Epic)' },
  description: { type: 'string', description: 'Issue type description', optional: true },
  subtask: { type: 'boolean', description: 'Whether this is a subtask type' },
  iconUrl: { type: 'string', description: 'URL to the issue type icon', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Project object properties from Jira API v3.
 * Based on IssueBean.fields.project structure.
 */
export const PROJECT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project ID' },
  key: { type: 'string', description: 'Project key (e.g., PROJ)' },
  name: { type: 'string', description: 'Project name' },
  projectTypeKey: {
    type: 'string',
    description: 'Project type key (e.g., software, business)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Project object output definition.
 */
export const PROJECT_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Jira project',
  properties: PROJECT_OUTPUT_PROPERTIES,
}

/**
 * Priority object properties from Jira API v3.
 * Based on IssueBean.fields.priority structure.
 */
export const PRIORITY_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Priority ID' },
  name: { type: 'string', description: 'Priority name (e.g., Highest, High, Medium, Low, Lowest)' },
  iconUrl: { type: 'string', description: 'URL to the priority icon', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Resolution object properties from Jira API v3.
 * Based on IssueBean.fields.resolution structure.
 */
export const RESOLUTION_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Resolution ID' },
  name: { type: 'string', description: "Resolution name (e.g., Fixed, Duplicate, Won't Fix)" },
  description: { type: 'string', description: 'Resolution description', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Component object properties from Jira API v3.
 * Based on IssueBean.fields.components structure.
 */
export const COMPONENT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Component ID' },
  name: { type: 'string', description: 'Component name' },
  description: { type: 'string', description: 'Component description', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Version object properties from Jira API v3.
 * Based on IssueBean.fields.fixVersions / versions structure.
 */
export const VERSION_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Version ID' },
  name: { type: 'string', description: 'Version name' },
  released: { type: 'boolean', description: 'Whether the version is released', optional: true },
  releaseDate: { type: 'string', description: 'Release date (YYYY-MM-DD)', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Time tracking object properties from Jira API v3.
 * Based on IssueBean.fields.timetracking structure.
 */
export const TIME_TRACKING_OUTPUT_PROPERTIES = {
  originalEstimate: {
    type: 'string',
    description: 'Original estimate in human-readable format (e.g., 1w 2d)',
    optional: true,
  },
  remainingEstimate: {
    type: 'string',
    description: 'Remaining estimate in human-readable format',
    optional: true,
  },
  timeSpent: {
    type: 'string',
    description: 'Time spent in human-readable format',
    optional: true,
  },
  originalEstimateSeconds: {
    type: 'number',
    description: 'Original estimate in seconds',
    optional: true,
  },
  remainingEstimateSeconds: {
    type: 'number',
    description: 'Remaining estimate in seconds',
    optional: true,
  },
  timeSpentSeconds: {
    type: 'number',
    description: 'Time spent in seconds',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Time tracking object output definition.
 */
export const TIME_TRACKING_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Time tracking information',
  properties: TIME_TRACKING_OUTPUT_PROPERTIES,
  optional: true,
}

/**
 * Issue link object properties from Jira API v3.
 * Based on IssueBean.fields.issuelinks structure.
 */
export const ISSUE_LINK_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Issue link ID' },
  type: {
    type: 'object',
    description: 'Link type information',
    properties: {
      id: { type: 'string', description: 'Link type ID' },
      name: { type: 'string', description: 'Link type name (e.g., Blocks, Relates)' },
      inward: { type: 'string', description: 'Inward description (e.g., is blocked by)' },
      outward: { type: 'string', description: 'Outward description (e.g., blocks)' },
    },
  },
  inwardIssue: {
    type: 'object',
    description: 'Inward linked issue',
    properties: {
      id: { type: 'string', description: 'Issue ID' },
      key: { type: 'string', description: 'Issue key' },
      statusName: { type: 'string', description: 'Issue status name', optional: true },
      summary: { type: 'string', description: 'Issue summary', optional: true },
    },
    optional: true,
  },
  outwardIssue: {
    type: 'object',
    description: 'Outward linked issue',
    properties: {
      id: { type: 'string', description: 'Issue ID' },
      key: { type: 'string', description: 'Issue key' },
      statusName: { type: 'string', description: 'Issue status name', optional: true },
      summary: { type: 'string', description: 'Issue summary', optional: true },
    },
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Subtask item properties from Jira API v3.
 */
export const SUBTASK_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Subtask issue ID' },
  key: { type: 'string', description: 'Subtask issue key' },
  summary: { type: 'string', description: 'Subtask summary' },
  statusName: { type: 'string', description: 'Subtask status name' },
  issueTypeName: { type: 'string', description: 'Subtask issue type name', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Comment item properties from Jira API v3.
 * Based on GET /rest/api/3/issue/{issueIdOrKey}/comment response.
 */
export const COMMENT_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Comment ID' },
  body: { type: 'string', description: 'Comment body text (extracted from ADF)' },
  author: {
    type: 'object',
    description: 'Comment author',
    properties: USER_OUTPUT_PROPERTIES,
  },
  authorName: { type: 'string', description: 'Comment author display name' },
  updateAuthor: {
    type: 'object',
    description: 'User who last updated the comment',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  created: { type: 'string', description: 'ISO 8601 timestamp when the comment was created' },
  updated: { type: 'string', description: 'ISO 8601 timestamp when the comment was last updated' },
  visibility: {
    type: 'object',
    description: 'Comment visibility restriction',
    properties: {
      type: { type: 'string', description: 'Restriction type (e.g., role, group)' },
      value: { type: 'string', description: 'Restriction value (e.g., Administrators)' },
    },
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Comment object output definition.
 */
export const COMMENT_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Jira comment object',
  properties: COMMENT_ITEM_PROPERTIES,
}

/**
 * Comments array output definition.
 */
export const COMMENTS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Array of Jira comments',
  items: {
    type: 'object',
    properties: COMMENT_ITEM_PROPERTIES,
  },
}

/**
 * Attachment item properties from Jira API v3.
 * Based on IssueBean.fields.attachment structure.
 */
export const ATTACHMENT_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Attachment ID' },
  filename: { type: 'string', description: 'Attachment file name' },
  mimeType: { type: 'string', description: 'MIME type of the attachment' },
  size: { type: 'number', description: 'File size in bytes' },
  content: { type: 'string', description: 'URL to download the attachment content' },
  thumbnail: {
    type: 'string',
    description: 'URL to the attachment thumbnail',
    optional: true,
  },
  author: {
    type: 'object',
    description: 'Attachment author',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  authorName: { type: 'string', description: 'Attachment author display name' },
  created: { type: 'string', description: 'ISO 8601 timestamp when the attachment was created' },
} as const satisfies Record<string, OutputProperty>

/**
 * Attachment object output definition.
 */
export const ATTACHMENT_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Jira attachment object',
  properties: ATTACHMENT_ITEM_PROPERTIES,
}

/**
 * Attachments array output definition.
 */
export const ATTACHMENTS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Array of Jira attachments',
  items: {
    type: 'object',
    properties: ATTACHMENT_ITEM_PROPERTIES,
  },
}

/**
 * Worklog item properties from Jira API v3.
 * Based on GET /rest/api/3/issue/{issueIdOrKey}/worklog response.
 */
export const WORKLOG_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Worklog ID' },
  author: {
    type: 'object',
    description: 'Worklog author',
    properties: USER_OUTPUT_PROPERTIES,
  },
  authorName: { type: 'string', description: 'Worklog author display name' },
  updateAuthor: {
    type: 'object',
    description: 'User who last updated the worklog',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  comment: { type: 'string', description: 'Worklog comment text', optional: true },
  started: { type: 'string', description: 'ISO 8601 timestamp when the work started' },
  timeSpent: { type: 'string', description: 'Time spent in human-readable format (e.g., 3h 20m)' },
  timeSpentSeconds: { type: 'number', description: 'Time spent in seconds' },
  created: { type: 'string', description: 'ISO 8601 timestamp when the worklog was created' },
  updated: { type: 'string', description: 'ISO 8601 timestamp when the worklog was last updated' },
} as const satisfies Record<string, OutputProperty>

/**
 * Transition object properties from Jira API v3.
 * Based on GET /rest/api/3/issue/{issueIdOrKey}/transitions response.
 */
export const TRANSITION_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Transition ID' },
  name: { type: 'string', description: 'Transition name (e.g., Start Progress, Done)' },
  hasScreen: {
    type: 'boolean',
    description: 'Whether the transition has an associated screen',
    optional: true,
  },
  isGlobal: { type: 'boolean', description: 'Whether the transition is global', optional: true },
  isConditional: {
    type: 'boolean',
    description: 'Whether the transition is conditional',
    optional: true,
  },
  to: {
    type: 'object',
    description: 'Target status after transition',
    properties: STATUS_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Full issue item properties for retrieve/search outputs.
 * Based on IssueBean structure from Jira API v3.
 */
export const ISSUE_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Issue ID' },
  key: { type: 'string', description: 'Issue key (e.g., PROJ-123)' },
  self: { type: 'string', description: 'REST API URL for this issue' },
  summary: { type: 'string', description: 'Issue summary' },
  description: {
    type: 'string',
    description: 'Issue description text (extracted from ADF)',
    optional: true,
  },
  descriptionAdf: {
    type: 'json',
    description: 'Issue description as the raw Atlassian Document Format (ADF) document',
    optional: true,
  },
  renderedDescription: {
    type: 'string',
    description: 'Issue description rendered as HTML (requires the renderedFields expansion)',
    optional: true,
  },
  environment: {
    type: 'string',
    description: 'Environment text (extracted from ADF)',
    optional: true,
  },
  status: {
    type: 'object',
    description: 'Issue status',
    properties: STATUS_OUTPUT_PROPERTIES,
  },
  statusName: {
    type: 'string',
    description: 'Issue status name (e.g., Open, In Progress, Done)',
  },
  issuetype: {
    type: 'object',
    description: 'Issue type',
    properties: ISSUE_TYPE_OUTPUT_PROPERTIES,
  },
  project: {
    type: 'object',
    description: 'Project the issue belongs to',
    properties: PROJECT_OUTPUT_PROPERTIES,
  },
  priority: {
    type: 'object',
    description: 'Issue priority',
    properties: PRIORITY_OUTPUT_PROPERTIES,
    optional: true,
  },
  assignee: {
    type: 'object',
    description: 'Assigned user',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  assigneeName: {
    type: 'string',
    description: 'Assignee display name or account ID',
    optional: true,
  },
  reporter: {
    type: 'object',
    description: 'Reporter user',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  creator: {
    type: 'object',
    description: 'Issue creator',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  labels: {
    type: 'array',
    description: 'Issue labels',
    items: { type: 'string' },
  },
  components: {
    type: 'array',
    description: 'Issue components',
    items: {
      type: 'object',
      properties: COMPONENT_OUTPUT_PROPERTIES,
    },
    optional: true,
  },
  fixVersions: {
    type: 'array',
    description: 'Fix versions',
    items: {
      type: 'object',
      properties: VERSION_OUTPUT_PROPERTIES,
    },
    optional: true,
  },
  resolution: {
    type: 'object',
    description: 'Issue resolution',
    properties: RESOLUTION_OUTPUT_PROPERTIES,
    optional: true,
  },
  duedate: { type: 'string', description: 'Due date (YYYY-MM-DD)', optional: true },
  created: { type: 'string', description: 'ISO 8601 timestamp when the issue was created' },
  updated: { type: 'string', description: 'ISO 8601 timestamp when the issue was last updated' },
  resolutiondate: {
    type: 'string',
    description: 'ISO 8601 timestamp when the issue was resolved',
    optional: true,
  },
  timetracking: TIME_TRACKING_OUTPUT,
  parent: {
    type: 'object',
    description: 'Parent issue (for subtasks)',
    properties: {
      id: { type: 'string', description: 'Parent issue ID' },
      key: { type: 'string', description: 'Parent issue key' },
      summary: { type: 'string', description: 'Parent issue summary', optional: true },
    },
    optional: true,
  },
  issuelinks: {
    type: 'array',
    description: 'Linked issues',
    items: {
      type: 'object',
      properties: ISSUE_LINK_ITEM_PROPERTIES,
    },
    optional: true,
  },
  subtasks: {
    type: 'array',
    description: 'Subtask issues',
    items: {
      type: 'object',
      properties: SUBTASK_ITEM_PROPERTIES,
    },
    optional: true,
  },
  votes: {
    type: 'object',
    description: 'Vote information',
    properties: {
      votes: { type: 'number', description: 'Number of votes' },
      hasVoted: { type: 'boolean', description: 'Whether the current user has voted' },
    },
    optional: true,
  },
  watches: {
    type: 'object',
    description: 'Watch information',
    properties: {
      watchCount: { type: 'number', description: 'Number of watchers' },
      isWatching: { type: 'boolean', description: 'Whether the current user is watching' },
    },
    optional: true,
  },
  comments: {
    type: 'array',
    description: 'Issue comments (fetched separately)',
    items: {
      type: 'object',
      properties: COMMENT_ITEM_PROPERTIES,
    },
    optional: true,
  },
  worklogs: {
    type: 'array',
    description: 'Issue worklogs (fetched separately)',
    items: {
      type: 'object',
      properties: WORKLOG_ITEM_PROPERTIES,
    },
    optional: true,
  },
  attachments: {
    type: 'array',
    description: 'Issue attachments',
    items: {
      type: 'object',
      properties: ATTACHMENT_ITEM_PROPERTIES,
    },
    optional: true,
  },
  watchers: {
    type: 'array',
    description: 'Users watching the issue',
    items: { type: 'object', properties: USER_OUTPUT_PROPERTIES },
    optional: true,
  },
  customFields: {
    type: 'json',
    description:
      'Every customfield_* value Jira returned, keyed by field ID (e.g., sprint, story points, team). Use the names output or Get Fields to map IDs to names.',
    optional: true,
  },
  names: {
    type: 'json',
    description: 'Map of field ID to display name for every returned field',
    optional: true,
  },
  issueKey: { type: 'string', description: 'Issue key (e.g., PROJ-123)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Search issue item properties (lighter than full issue for search results).
 * Based on POST /rest/api/3/search/jql response.
 */
export const SEARCH_ISSUE_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Issue ID' },
  key: { type: 'string', description: 'Issue key (e.g., PROJ-123)' },
  self: { type: 'string', description: 'REST API URL for this issue' },
  summary: { type: 'string', description: 'Issue summary' },
  description: {
    type: 'string',
    description: 'Issue description text (extracted from ADF)',
    optional: true,
  },
  descriptionAdf: {
    type: 'json',
    description:
      'Issue description as the raw Atlassian Document Format (ADF) document. Only included when the fields param is set',
    optional: true,
  },
  renderedDescription: {
    type: 'string',
    description:
      'Issue description rendered as HTML. Only included when expand includes renderedFields',
    optional: true,
  },
  environment: {
    type: 'string',
    description: 'Environment text (extracted from ADF)',
    optional: true,
  },
  status: {
    type: 'object',
    description: 'Issue status',
    properties: STATUS_OUTPUT_PROPERTIES,
  },
  statusName: {
    type: 'string',
    description: 'Issue status name (e.g., Open, In Progress, Done)',
  },
  issuetype: {
    type: 'object',
    description: 'Issue type',
    properties: ISSUE_TYPE_OUTPUT_PROPERTIES,
  },
  project: {
    type: 'object',
    description: 'Project the issue belongs to',
    properties: PROJECT_OUTPUT_PROPERTIES,
  },
  priority: {
    type: 'object',
    description: 'Issue priority',
    properties: PRIORITY_OUTPUT_PROPERTIES,
    optional: true,
  },
  assignee: {
    type: 'object',
    description: 'Assigned user',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  assigneeName: {
    type: 'string',
    description: 'Assignee display name or account ID',
    optional: true,
  },
  reporter: {
    type: 'object',
    description: 'Reporter user',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  labels: {
    type: 'array',
    description: 'Issue labels',
    items: { type: 'string' },
  },
  components: {
    type: 'array',
    description: 'Issue components',
    items: {
      type: 'object',
      properties: COMPONENT_OUTPUT_PROPERTIES,
    },
    optional: true,
  },
  resolution: {
    type: 'object',
    description: 'Issue resolution',
    properties: RESOLUTION_OUTPUT_PROPERTIES,
    optional: true,
  },
  duedate: { type: 'string', description: 'Due date (YYYY-MM-DD)', optional: true },
  created: { type: 'string', description: 'ISO 8601 timestamp when the issue was created' },
  updated: { type: 'string', description: 'ISO 8601 timestamp when the issue was last updated' },
  creator: {
    type: 'object',
    description: 'Issue creator',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  fixVersions: {
    type: 'array',
    description: 'Fix versions',
    items: { type: 'object', properties: VERSION_OUTPUT_PROPERTIES },
    optional: true,
  },
  resolutiondate: {
    type: 'string',
    description: 'ISO 8601 timestamp when the issue was resolved',
    optional: true,
  },
  timetracking: TIME_TRACKING_OUTPUT,
  parent: {
    type: 'object',
    description: 'Parent issue (subtask parent or epic)',
    properties: {
      id: { type: 'string', description: 'Parent issue ID' },
      key: { type: 'string', description: 'Parent issue key' },
      summary: { type: 'string', description: 'Parent issue summary', optional: true },
    },
    optional: true,
  },
  issuelinks: {
    type: 'array',
    description: 'Linked issues. Only included when the fields param is set',
    items: { type: 'object', properties: ISSUE_LINK_ITEM_PROPERTIES },
    optional: true,
  },
  subtasks: {
    type: 'array',
    description: 'Subtask issues. Only included when the fields param is set',
    items: { type: 'object', properties: SUBTASK_ITEM_PROPERTIES },
    optional: true,
  },
  votes: {
    type: 'object',
    description: 'Vote information',
    properties: {
      votes: { type: 'number', description: 'Number of votes' },
      hasVoted: { type: 'boolean', description: 'Whether the current user has voted' },
    },
    optional: true,
  },
  watches: {
    type: 'object',
    description: 'Watch information',
    properties: {
      watchCount: { type: 'number', description: 'Number of watchers' },
      isWatching: { type: 'boolean', description: 'Whether the current user is watching' },
    },
    optional: true,
  },
  attachments: {
    type: 'array',
    description:
      'Attachment metadata (no file contents). Only included when the fields param is set',
    items: { type: 'object', properties: ATTACHMENT_ITEM_PROPERTIES },
    optional: true,
  },
  customFields: {
    type: 'json',
    description:
      'Every customfield_* value Jira returned, keyed by field ID (e.g., sprint, story points, team). Only included when the fields param is set; use the names output or Get Fields to map IDs to names.',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Common timestamp output property.
 */
export const TIMESTAMP_OUTPUT: OutputProperty = {
  type: 'string',
  description: 'ISO 8601 timestamp of the operation',
}

/**
 * Common success status output property.
 */
export const SUCCESS_OUTPUT: OutputProperty = {
  type: 'boolean',
  description: 'Operation success status',
}

/** Paging fields returned by Jira list endpoints. */
export const PAGE_OUTPUT_PROPERTIES = {
  total: { type: 'number', description: 'Total number of matching items', optional: true },
  startAt: { type: 'number', description: 'Pagination start index' },
  maxResults: { type: 'number', description: 'Maximum results per page' },
  isLast: {
    type: 'boolean',
    description: 'Whether this is the last page of results',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** One entry of `GET /issue/{issueIdOrKey}/changelog`. */
export const CHANGELOG_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Change ID' },
  author: {
    type: 'object',
    description: 'User who made the change',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  created: { type: 'string', description: 'ISO 8601 timestamp of the change' },
  items: {
    type: 'array',
    description: 'Fields changed',
    items: {
      type: 'object',
      properties: {
        field: { type: 'string', description: 'Name of the changed field (e.g., status)' },
        fieldId: { type: 'string', description: 'ID of the changed field', optional: true },
        fieldType: { type: 'string', description: 'Type of the changed field', optional: true },
        from: {
          type: 'string',
          description: 'Original value (an ID for fields such as status)',
          optional: true,
        },
        fromText: { type: 'string', description: 'Original value as text', optional: true },
        to: {
          type: 'string',
          description: 'New value (an ID for fields such as status)',
          optional: true,
        },
        toText: { type: 'string', description: 'New value as text', optional: true },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

/** One entry of `GET /issue/{issueIdOrKey}/remotelink`. */
export const REMOTE_LINK_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Remote link ID' },
  globalId: { type: 'string', description: 'ID of the item on the remote system', optional: true },
  relationship: {
    type: 'string',
    description: 'Relationship between the issue and the linked item',
    optional: true,
  },
  url: { type: 'string', description: 'URL of the linked item' },
  title: { type: 'string', description: 'Title of the linked item' },
  summary: { type: 'string', description: 'Summary of the linked item', optional: true },
  resolved: { type: 'boolean', description: 'Whether the linked item is resolved', optional: true },
  applicationName: {
    type: 'string',
    description: 'Name of the remote application',
    optional: true,
  },
  applicationType: {
    type: 'string',
    description: 'Type of the remote application',
    optional: true,
  },
  self: { type: 'string', description: 'REST API URL of the remote link' },
} as const satisfies Record<string, OutputProperty>

/** A project version, with the `issuesstatus` expansion. */
export const PROJECT_VERSION_PROPERTIES = {
  id: { type: 'string', description: 'Version ID' },
  name: { type: 'string', description: 'Version name' },
  description: { type: 'string', description: 'Version description', optional: true },
  projectId: {
    type: 'number',
    description: 'ID of the project the version belongs to',
    optional: true,
  },
  archived: { type: 'boolean', description: 'Whether the version is archived' },
  released: { type: 'boolean', description: 'Whether the version is released' },
  overdue: { type: 'boolean', description: 'Whether the version is overdue', optional: true },
  startDate: { type: 'string', description: 'Start date (YYYY-MM-DD)', optional: true },
  releaseDate: { type: 'string', description: 'Release date (YYYY-MM-DD)', optional: true },
  issueCounts: {
    type: 'object',
    description: 'Number of issues fixed in this version, by status category',
    properties: {
      toDo: { type: 'number', description: 'Issues to do' },
      inProgress: { type: 'number', description: 'Issues in progress' },
      done: { type: 'number', description: 'Issues done' },
      unmapped: { type: 'number', description: 'Issues whose status has no mapped category' },
    },
    optional: true,
  },
  self: { type: 'string', description: 'REST API URL of the version' },
} as const satisfies Record<string, OutputProperty>

/** One entry of `GET /project/{projectIdOrKey}/component`. */
export const PROJECT_COMPONENT_PROPERTIES = {
  id: { type: 'string', description: 'Component ID' },
  name: { type: 'string', description: 'Component name' },
  description: { type: 'string', description: 'Component description', optional: true },
  issueCount: { type: 'number', description: 'Number of issues in the component', optional: true },
  assigneeType: {
    type: 'string',
    description:
      'Default assignee for new issues: PROJECT_DEFAULT, COMPONENT_LEAD, PROJECT_LEAD, or UNASSIGNED',
    optional: true,
  },
  lead: {
    type: 'object',
    description: 'Component lead',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  self: {
    type: 'string',
    description: 'REST API URL of the issue count for the component',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** One issue link type. */
export const LINK_TYPE_PROPERTIES = {
  id: { type: 'string', description: 'Link type ID' },
  name: { type: 'string', description: 'Link type name (e.g., Blocks)' },
  inward: { type: 'string', description: 'Inward description (e.g., is blocked by)' },
  outward: { type: 'string', description: 'Outward description (e.g., blocks)' },
  self: { type: 'string', description: 'REST API URL of the link type' },
} as const satisfies Record<string, OutputProperty>

/** One entry of `GET /project/{projectIdOrKey}/statuses`. */
export const ISSUE_TYPE_STATUSES_PROPERTIES = {
  id: { type: 'string', description: 'Issue type ID' },
  name: { type: 'string', description: 'Issue type name' },
  subtask: { type: 'boolean', description: 'Whether this is a subtask type' },
  statuses: {
    type: 'array',
    description: 'Valid statuses for the issue type',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Status ID' },
        name: { type: 'string', description: 'Status name' },
        description: { type: 'string', description: 'Status description', optional: true },
        categoryKey: {
          type: 'string',
          description: 'Status category key (e.g., new, indeterminate, done)',
          optional: true,
        },
        categoryName: { type: 'string', description: 'Status category name', optional: true },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

/** One field of the create issue metadata. */
export const CREATE_FIELD_PROPERTIES = {
  fieldId: { type: 'string', description: 'Field ID (e.g., summary, customfield_10001)' },
  key: { type: 'string', description: 'Field key' },
  name: { type: 'string', description: 'Field name' },
  required: { type: 'boolean', description: 'Whether the field is required' },
  hasDefaultValue: {
    type: 'boolean',
    description: 'Whether the field has a default value',
    optional: true,
  },
  defaultValue: { type: 'json', description: 'Default value of the field', optional: true },
  operations: {
    type: 'array',
    description: 'Operations the field supports (e.g., set, add)',
    items: { type: 'string' },
  },
  schemaType: {
    type: 'string',
    description: 'Field value type (e.g., string, array, user)',
    optional: true,
  },
  itemType: {
    type: 'string',
    description: 'Type of each item when the value type is array',
    optional: true,
  },
  customType: { type: 'string', description: 'Custom field type identifier', optional: true },
  allowedValues: {
    type: 'json',
    description: 'Allowed values, when the field has a fixed list',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** One entry of `GET /filter/search`. */
export const FILTER_ITEM_PROPERTIES = {
  id: { type: 'string', description: 'Filter ID' },
  name: { type: 'string', description: 'Filter name' },
  description: { type: 'string', description: 'Filter description', optional: true },
  jql: { type: 'string', description: 'JQL query of the filter', optional: true },
  owner: {
    type: 'object',
    description: 'Filter owner',
    properties: USER_OUTPUT_PROPERTIES,
    optional: true,
  },
  favourite: {
    type: 'boolean',
    description: 'Whether the connected account marked the filter as a favorite',
    optional: true,
  },
  viewUrl: { type: 'string', description: 'URL to view the filter in Jira', optional: true },
  self: { type: 'string', description: 'REST API URL of the filter' },
} as const satisfies Record<string, OutputProperty>

/** A Jira Software sprint. */
export const SPRINT_PROPERTIES = {
  id: { type: 'number', description: 'Sprint ID' },
  self: { type: 'string', description: 'REST API URL of the sprint', optional: true },
  state: { type: 'string', description: 'Sprint state: future, active, or closed', optional: true },
  name: { type: 'string', description: 'Sprint name', optional: true },
  originBoardId: {
    type: 'number',
    description: 'ID of the board the sprint was created on',
    optional: true,
  },
  goal: { type: 'string', description: 'Sprint goal', optional: true },
  startDate: { type: 'string', description: 'Start timestamp', optional: true },
  endDate: { type: 'string', description: 'End timestamp', optional: true },
  completeDate: {
    type: 'string',
    description: 'Timestamp when the sprint was completed',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/** One entry of `GET /rest/agile/1.0/board`. */
export const BOARD_ITEM_PROPERTIES = {
  id: { type: 'number', description: 'Board ID' },
  name: { type: 'string', description: 'Board name', optional: true },
  type: { type: 'string', description: 'Board type: scrum, kanban, or simple', optional: true },
  isPrivate: { type: 'boolean', description: 'Whether the board is private', optional: true },
  location: {
    type: 'object',
    description: 'Project or user the board belongs to',
    optional: true,
    properties: {
      displayName: { type: 'string', description: 'Location display name', optional: true },
      projectId: { type: 'number', description: 'Project ID', optional: true },
      projectKey: { type: 'string', description: 'Project key', optional: true },
      projectName: { type: 'string', description: 'Project name', optional: true },
      userAccountId: { type: 'string', description: 'Account ID of the user', optional: true },
    },
  },
  self: { type: 'string', description: 'REST API URL of the board', optional: true },
} as const satisfies Record<string, OutputProperty>

export interface JiraRetrieveParams {
  accessToken: string
  issueKey: string
  domain: string
  includeAttachments?: boolean
  cloudId?: string
}

export interface JiraRetrieveResponse extends ToolResponse {
  output: {
    ts: string
    id: string
    issueKey: string
    key: string
    self: string
    summary: string
    description: string | null
    descriptionAdf: unknown
    renderedDescription: string | null
    environment: string | null
    watchers: Array<{
      accountId: string
      displayName: string
      active: boolean | null
      emailAddress: string | null
      avatarUrl: string | null
      accountType: string | null
      timeZone: string | null
    }>
    customFields: Record<string, unknown>
    names: Record<string, string> | null
    status: {
      id: string
      name: string
      description?: string | null
      statusCategory?: {
        id?: number
        key: string
        name: string
        colorName: string
      }
    }
    issuetype: {
      id: string
      name: string
      description?: string | null
      subtask: boolean
      iconUrl?: string | null
    }
    project: {
      id: string
      key: string
      name: string
      projectTypeKey?: string | null
    }
    priority: {
      id: string
      name: string
      iconUrl?: string | null
    } | null
    statusName: string
    assignee: {
      accountId: string
      displayName: string
      active: boolean | null
      emailAddress: string | null
      avatarUrl: string | null
      accountType: string | null
      timeZone: string | null
    } | null
    assigneeName: string | null
    reporter: {
      accountId: string
      displayName: string
      active: boolean | null
      emailAddress: string | null
      avatarUrl: string | null
      accountType: string | null
      timeZone: string | null
    } | null
    creator: {
      accountId: string
      displayName: string
      active: boolean | null
      emailAddress: string | null
      avatarUrl: string | null
      accountType: string | null
      timeZone: string | null
    } | null
    labels: string[]
    components: Array<{ id: string; name: string; description?: string | null }>
    fixVersions: Array<{
      id: string
      name: string
      released?: boolean | null
      releaseDate?: string | null
    }>
    resolution: { id: string; name: string; description?: string | null } | null
    duedate: string | null
    created: string
    updated: string
    resolutiondate: string | null
    timetracking: {
      originalEstimate?: string | null
      remainingEstimate?: string | null
      timeSpent?: string | null
      originalEstimateSeconds?: number | null
      remainingEstimateSeconds?: number | null
      timeSpentSeconds?: number | null
    } | null
    parent: { id: string; key: string; summary?: string | null } | null
    issuelinks: Array<{
      id: string
      type: { id: string; name: string; inward: string; outward: string }
      inwardIssue?: {
        id: string
        key: string
        statusName?: string | null
        summary?: string | null
      } | null
      outwardIssue?: {
        id: string
        key: string
        statusName?: string | null
        summary?: string | null
      } | null
    }>
    subtasks: Array<{
      id: string
      key: string
      summary: string
      statusName: string
      issueTypeName?: string | null
    }>
    votes: { votes: number; hasVoted: boolean } | null
    watches: { watchCount: number; isWatching: boolean } | null
    comments: Array<{
      id: string
      body: string
      author: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      authorName: string
      updateAuthor?: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      created: string
      updated: string
      visibility: { type: string; value: string } | null
    }>
    worklogs: Array<{
      id: string
      author: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      authorName: string
      updateAuthor?: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      comment?: string | null
      started: string
      timeSpent: string
      timeSpentSeconds: number
      created: string
      updated: string
    }>
    attachments: Array<{
      id: string
      filename: string
      mimeType: string
      size: number
      content: string
      thumbnail?: string | null
      author: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      authorName: string
      created: string
    }>
    issue: Record<string, unknown>
    files?: Array<{ name: string; mimeType: string; data: Buffer | string; size: number }>
  }
}

export interface JiraRetrieveBulkParams {
  accessToken: string
  domain: string
  projectId: string
  cloudId?: string
}

export interface JiraRetrieveResponseBulk extends ToolResponse {
  output: {
    ts: string
    total: number | null
    issues: Array<{
      id: string
      key: string
      self: string
      summary: string
      description: string | null
      status: { id: string; name: string }
      issuetype: { id: string; name: string }
      priority: { id: string; name: string } | null
      assignee: { accountId: string; displayName: string } | null
      created: string
      updated: string
    }>
    nextPageToken: string | null
    isLast: boolean
  }
}

export interface JiraUpdateParams {
  accessToken: string
  domain: string
  projectId?: string
  issueKey: string
  summary?: string
  description?: string
  priority?: string
  assignee?: string
  labels?: string[]
  components?: string[]
  duedate?: string
  fixVersions?: string[]
  environment?: string
  customFieldId?: string
  customFieldValue?: string
  customFields?: Record<string, unknown> | string
  parent?: string | { key: string } | { id: string }
  notifyUsers?: boolean
  cloudId?: string
}

export interface JiraUpdateResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    summary: string
    success: boolean
  }
}

export interface JiraWriteParams {
  accessToken: string
  domain: string
  projectId: string
  summary: string
  description?: string
  priority?: string
  assignee?: string
  cloudId?: string
  issueType: string
  parent?: { key: string }
  labels?: string[]
  components?: string[]
  duedate?: string
  fixVersions?: string[]
  reporter?: string
  environment?: string
  customFieldId?: string
  customFieldValue?: string
  customFields?: Record<string, unknown> | string
}

export interface JiraWriteResponse extends ToolResponse {
  output: {
    ts: string
    id: string
    issueKey: string
    self: string
    summary: string
    success: boolean
    url: string
    assigneeId: string | null
    warning?: string
  }
}

export interface JiraDeleteIssueParams {
  accessToken: string
  domain: string
  issueKey: string
  cloudId?: string
  deleteSubtasks?: boolean
}

export interface JiraDeleteIssueResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    success: boolean
  }
}

export interface JiraAssignIssueParams {
  accessToken: string
  domain: string
  issueKey: string
  accountId: string
  cloudId?: string
}

export interface JiraAssignIssueResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    assigneeId: string
    success: boolean
  }
}

export interface JiraTransitionIssueParams {
  accessToken: string
  domain: string
  issueKey: string
  transitionId: string
  comment?: string
  resolution?: string
  fields?: Record<string, unknown> | string
  cloudId?: string
}

export interface JiraTransitionIssueResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    transitionId: string
    transitionName: string | null
    toStatus: { id: string; name: string } | null
    success: boolean
  }
}

export interface JiraSearchIssuesParams {
  accessToken: string
  domain: string
  jql: string
  nextPageToken?: string
  maxResults?: number
  fields?: string[]
  expand?: string
  cloudId?: string
}

export interface JiraSearchIssuesResponse extends ToolResponse {
  output: {
    ts: string
    issues: Array<{
      id: string
      key: string
      self: string
      summary: string
      description: string | null
      status: {
        id: string
        name: string
        description?: string
        statusCategory?: { id: number; key: string; name: string; colorName: string }
      }
      statusName: string
      issuetype: {
        id: string
        name: string
        description?: string
        subtask: boolean
        iconUrl?: string
      }
      project: { id: string; key: string; name: string; projectTypeKey?: string }
      priority: { id: string; name: string; iconUrl?: string } | null
      assignee: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      assigneeName: string | null
      reporter: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      labels: string[]
      components: Array<{ id: string; name: string; description?: string }>
      resolution: { id: string; name: string; description?: string } | null
      duedate: string | null
      created: string
      updated: string
      descriptionAdf?: unknown
      renderedDescription?: string | null
      environment?: string | null
      creator?: JiraRetrieveResponse['output']['creator']
      fixVersions?: JiraRetrieveResponse['output']['fixVersions']
      resolutiondate?: string | null
      timetracking?: JiraRetrieveResponse['output']['timetracking']
      parent?: JiraRetrieveResponse['output']['parent']
      issuelinks?: JiraRetrieveResponse['output']['issuelinks']
      subtasks?: JiraRetrieveResponse['output']['subtasks']
      votes?: JiraRetrieveResponse['output']['votes']
      watches?: JiraRetrieveResponse['output']['watches']
      attachments?: JiraRetrieveResponse['output']['attachments']
      customFields?: Record<string, unknown>
    }>
    nextPageToken: string | null
    isLast: boolean
    total: number | null
    names?: Record<string, string> | null
  }
}

export interface JiraAddCommentParams {
  accessToken: string
  domain: string
  issueKey: string
  body: string
  visibility?: { type: string; value: string }
  cloudId?: string
}

export interface JiraAddCommentResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    commentId: string
    body: string
    author: { accountId: string; displayName: string }
    created: string
    updated: string
    success: boolean
  }
}

export interface JiraGetCommentsParams {
  accessToken: string
  domain: string
  issueKey: string
  startAt?: number
  maxResults?: number
  orderBy?: string
  cloudId?: string
}

export interface JiraGetCommentsResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    total: number
    startAt: number
    maxResults: number
    comments: Array<{
      id: string
      body: string
      author: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      authorName: string
      updateAuthor: {
        accountId: string
        displayName: string
        active: boolean | null
        emailAddress: string | null
        avatarUrl: string | null
        accountType: string | null
        timeZone: string | null
      } | null
      created: string
      updated: string
      visibility: { type: string; value: string } | null
    }>
  }
}

export interface JiraUpdateCommentParams {
  accessToken: string
  domain: string
  issueKey: string
  commentId: string
  body: string
  visibility?: { type: string; value: string }
  cloudId?: string
}

export interface JiraUpdateCommentResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    commentId: string
    body: string
    author: { accountId: string; displayName: string }
    created: string
    updated: string
    success: boolean
  }
}

export interface JiraDeleteCommentParams {
  accessToken: string
  domain: string
  issueKey: string
  commentId: string
  cloudId?: string
}

export interface JiraDeleteCommentResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    commentId: string
    success: boolean
  }
}

export interface JiraGetAttachmentsParams {
  accessToken: string
  domain: string
  issueKey: string
  includeAttachments?: boolean
  cloudId?: string
}

export interface JiraGetAttachmentsResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    attachments: Array<{
      id: string
      filename: string
      mimeType: string
      size: number
      content: string
      thumbnail: string | null
      author: { accountId: string; displayName: string } | null
      authorName: string
      created: string
    }>
    files?: Array<{ name: string; mimeType: string; data: Buffer | string; size: number }>
  }
}

export interface JiraDeleteAttachmentParams {
  accessToken: string
  domain: string
  attachmentId: string
  cloudId?: string
}

export interface JiraDeleteAttachmentResponse extends ToolResponse {
  output: {
    ts: string
    attachmentId: string
    success: boolean
  }
}

export interface JiraAddAttachmentParams {
  accessToken: string
  domain: string
  issueKey: string
  files: UserFile[]
  cloudId?: string
}

export interface JiraAddAttachmentResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    attachments: Array<{
      id: string
      filename: string
      mimeType: string
      size: number
      content: string
    }>
    attachmentIds: string[]
    files: UserFile[]
  }
}

export interface JiraAddWorklogParams {
  accessToken: string
  domain: string
  issueKey: string
  timeSpentSeconds: number
  comment?: string
  started?: string
  visibility?: { type: string; value: string }
  cloudId?: string
}

export interface JiraAddWorklogResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    worklogId: string
    timeSpent: string
    timeSpentSeconds: number
    author: { accountId: string; displayName: string }
    started: string
    created: string
    success: boolean
  }
}

export interface JiraGetWorklogsParams {
  accessToken: string
  domain: string
  issueKey: string
  startAt?: number
  maxResults?: number
  cloudId?: string
}

export interface JiraGetWorklogsResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    total: number
    startAt: number
    maxResults: number
    worklogs: Array<{
      id: string
      author: { accountId: string; displayName: string }
      authorName: string
      updateAuthor: { accountId: string; displayName: string } | null
      comment: string | null
      started: string
      timeSpent: string
      timeSpentSeconds: number
      created: string
      updated: string
    }>
  }
}

export interface JiraUpdateWorklogParams {
  accessToken: string
  domain: string
  issueKey: string
  worklogId: string
  timeSpentSeconds?: number
  comment?: string
  started?: string
  visibility?: { type: string; value: string }
  cloudId?: string
}

export interface JiraUpdateWorklogResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    worklogId: string
    timeSpent: string | null
    timeSpentSeconds: number | null
    comment: string | null
    author: {
      accountId: string
      displayName: string
      active: boolean | null
      emailAddress: string | null
      avatarUrl: string | null
      accountType: string | null
      timeZone: string | null
    } | null
    updateAuthor: {
      accountId: string
      displayName: string
      active: boolean | null
      emailAddress: string | null
      avatarUrl: string | null
      accountType: string | null
      timeZone: string | null
    } | null
    started: string | null
    created: string | null
    updated: string | null
    success: boolean
  }
}

export interface JiraDeleteWorklogParams {
  accessToken: string
  domain: string
  issueKey: string
  worklogId: string
  cloudId?: string
}

export interface JiraDeleteWorklogResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    worklogId: string
    success: boolean
  }
}

export interface JiraCreateIssueLinkParams {
  accessToken: string
  domain: string
  inwardIssueKey: string
  outwardIssueKey: string
  linkType: string
  comment?: string
  cloudId?: string
}

export interface JiraCreateIssueLinkResponse extends ToolResponse {
  output: {
    ts: string
    inwardIssue: string
    outwardIssue: string
    linkType: string
    linkId: string | null
    success: boolean
  }
}

export interface JiraDeleteIssueLinkParams {
  accessToken: string
  domain: string
  linkId: string
  cloudId?: string
}

export interface JiraDeleteIssueLinkResponse extends ToolResponse {
  output: {
    ts: string
    linkId: string
    success: boolean
  }
}

export interface JiraAddWatcherParams {
  accessToken: string
  domain: string
  issueKey: string
  accountId: string
  cloudId?: string
}

export interface JiraAddWatcherResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    watcherAccountId: string
    success: boolean
  }
}

export interface JiraRemoveWatcherParams {
  accessToken: string
  domain: string
  issueKey: string
  accountId: string
  cloudId?: string
}

export interface JiraRemoveWatcherResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    watcherAccountId: string
    success: boolean
  }
}

export interface JiraGetUsersParams {
  accessToken: string
  domain: string
  accountId?: string
  startAt?: number
  maxResults?: number
  cloudId?: string
}

export interface JiraSearchUsersParams {
  accessToken: string
  domain: string
  query: string
  maxResults?: number
  startAt?: number
  cloudId?: string
}

export interface JiraSearchUsersResponse extends ToolResponse {
  output: {
    ts: string
    users: Array<{
      accountId: string
      accountType?: string | null
      active?: boolean | null
      displayName: string
      emailAddress?: string | null
      avatarUrl?: string | null
      timeZone?: string | null
      self?: string | null
    }>
    total: number
    startAt: number
    maxResults: number
  }
}

export interface JiraGetUsersResponse extends ToolResponse {
  output: {
    ts: string
    users: Array<{
      accountId: string
      accountType?: string
      active: boolean
      displayName: string
      emailAddress?: string
      avatarUrl?: string
      avatarUrls?: Record<string, string> | null
      timeZone?: string
      self?: string | null
    }>
    total: number
    startAt: number
    maxResults: number
  }
}

export interface JiraListProjectsParams {
  accessToken: string
  domain: string
  query?: string
  action?: 'view' | 'browse'
  startAt?: number
  maxResults?: number
  cloudId?: string
}

export interface JiraListProjectsResponse extends ToolResponse {
  output: {
    ts: string
    projects: Array<{
      id: string
      key: string
      name: string
      projectTypeKey?: string | null
      simplified?: boolean | null
      style?: string | null
      isPrivate?: boolean | null
      url?: string | null
      leadDisplayName?: string | null
      leadAccountId?: string | null
    }>
    total: number
    startAt: number
    maxResults: number
    isLast?: boolean | null
  }
}

export interface JiraGetProjectParams {
  accessToken: string
  domain: string
  projectId: string
  cloudId?: string
}

export interface JiraGetProjectResponse extends ToolResponse {
  output: {
    ts: string
    id: string
    key: string
    name: string
    description?: string | null
    projectTypeKey?: string | null
    simplified?: boolean | null
    style?: string | null
    isPrivate?: boolean | null
    url?: string | null
    leadDisplayName?: string | null
    leadAccountId?: string | null
    issueTypes: Array<{
      id: string
      name: string
      subtask?: boolean | null
    }>
  }
}

export interface JiraGetTransitionsParams {
  accessToken: string
  domain: string
  issueKey: string
  cloudId?: string
}

export interface JiraGetTransitionsResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    transitions: Array<{
      id: string
      name: string
      toStatusId?: string | null
      toStatusName?: string | null
      toStatusCategory?: string | null
      isAvailable?: boolean | null
      hasScreen?: boolean | null
    }>
    total: number
  }
}

export interface JiraListIssueTypesParams {
  accessToken: string
  domain: string
  cloudId?: string
}

export interface JiraListIssueTypesResponse extends ToolResponse {
  output: {
    ts: string
    issueTypes: Array<{
      id: string
      name: string
      description?: string | null
      subtask?: boolean | null
      hierarchyLevel?: number | null
      iconUrl?: string | null
      scope?: string | null
    }>
    total: number
  }
}

export interface JiraGetFieldsParams {
  accessToken: string
  domain: string
  cloudId?: string
}

export interface JiraGetFieldsResponse extends ToolResponse {
  output: {
    ts: string
    fields: Array<{
      id: string
      key?: string | null
      name: string
      custom?: boolean | null
      navigable?: boolean | null
      searchable?: boolean | null
      schemaType?: string | null
      customType?: string | null
    }>
    total: number
  }
}

export interface JiraCreateSprintParams {
  accessToken: string
  domain: string
  cloudId?: string
  originBoardId: number
  name: string
  goal?: string
  startDate?: string
  endDate?: string
}

export interface JiraCreateSprintResponse extends ToolResponse {
  output: {
    warning?: string
    sprint?: {
      id: number
      self: string
      state: string
      name: string
      originBoardId: number
      goal?: string
      startDate?: string
      endDate?: string
    }
  }
}

export interface JiraConnectionParams {
  accessToken: string
  domain: string
  cloudId?: string
}

interface JiraPagedParams extends JiraConnectionParams {
  startAt?: number
  maxResults?: number
}

/** A `PageBean` response: `startAt`/`maxResults` paging over `values`. */
export interface JiraPage<T> {
  startAt?: number
  maxResults?: number
  total?: number
  isLast?: boolean
  values?: T[]
}

export interface JiraPageOutput {
  total: number | null
  startAt: number
  maxResults: number
  isLast: boolean | null
}

type JiraUser = NonNullable<JiraRetrieveResponse['output']['assignee']>

export interface JiraRawVersion {
  id?: string
  name?: string
  description?: string | null
  projectId?: number
  archived?: boolean
  released?: boolean
  overdue?: boolean
  startDate?: string
  releaseDate?: string
  issuesStatusForFixVersion?: {
    toDo?: number
    inProgress?: number
    done?: number
    unmapped?: number
  } | null
  self?: string
}

export interface JiraVersion {
  id: string
  name: string
  description: string | null
  projectId: number | null
  archived: boolean
  released: boolean
  overdue: boolean | null
  startDate: string | null
  releaseDate: string | null
  issueCounts: { toDo: number; inProgress: number; done: number; unmapped: number } | null
  self: string
}

export interface JiraGetChangelogParams extends JiraPagedParams {
  issueKey: string
}

export interface JiraGetChangelogResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    changes: Array<{
      id: string
      author: JiraUser | null
      created: string
      items: Array<{
        field: string
        fieldId: string | null
        fieldType: string | null
        from: string | null
        fromText: string | null
        to: string | null
        toText: string | null
      }>
    }>
  } & JiraPageOutput
}

export interface JiraGetRemoteLinksParams extends JiraConnectionParams {
  issueKey: string
}

export interface JiraGetRemoteLinksResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    remoteLinks: Array<{
      id: string
      globalId: string | null
      relationship: string | null
      url: string
      title: string
      summary: string | null
      resolved: boolean | null
      applicationName: string | null
      applicationType: string | null
      self: string
    }>
    total: number
  }
}

export interface JiraAddRemoteLinkParams extends JiraConnectionParams {
  issueKey: string
  url: string
  title: string
  summary?: string
  relationship?: string
  globalId?: string
}

export interface JiraAddRemoteLinkResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    remoteLinkId: string
    self: string
    success: boolean
  }
}

export interface JiraDeleteRemoteLinkParams extends JiraConnectionParams {
  issueKey: string
  remoteLinkId: string
}

export interface JiraDeleteRemoteLinkResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    remoteLinkId: string
    success: boolean
  }
}

export interface JiraListVersionsParams extends JiraPagedParams {
  projectId: string
  query?: string
  status?: string
  orderBy?: string
}

export interface JiraListVersionsResponse extends ToolResponse {
  output: {
    ts: string
    versions: JiraVersion[]
  } & JiraPageOutput
}

export interface JiraGetVersionParams extends JiraConnectionParams {
  versionId: string
}

export interface JiraGetVersionResponse extends ToolResponse {
  output: {
    ts: string
    version: JiraVersion
  }
}

export interface JiraListComponentsParams extends JiraPagedParams {
  projectId: string
  query?: string
}

export interface JiraListComponentsResponse extends ToolResponse {
  output: {
    ts: string
    components: Array<{
      id: string
      name: string
      description: string | null
      issueCount: number | null
      assigneeType: string | null
      lead: JiraUser | null
      self: string | null
    }>
  } & JiraPageOutput
}

export type JiraListLinkTypesParams = JiraConnectionParams

export interface JiraListLinkTypesResponse extends ToolResponse {
  output: {
    ts: string
    linkTypes: Array<{ id: string; name: string; inward: string; outward: string; self: string }>
    total: number
  }
}

export interface JiraGetProjectStatusesParams extends JiraConnectionParams {
  projectId: string
}

export interface JiraGetProjectStatusesResponse extends ToolResponse {
  output: {
    ts: string
    issueTypes: Array<{
      id: string
      name: string
      subtask: boolean
      statuses: Array<{
        id: string
        name: string
        description: string | null
        categoryKey: string | null
        categoryName: string | null
      }>
    }>
  }
}

export interface JiraGetCreateFieldsParams extends JiraConnectionParams {
  projectId: string
  issueTypeId: string
  startAt?: number
  maxResults?: number
}

export interface JiraGetCreateFieldsResponse extends ToolResponse {
  output: {
    ts: string
    fields: Array<{
      fieldId: string
      key: string
      name: string
      required: boolean
      hasDefaultValue: boolean | null
      defaultValue: unknown
      operations: string[]
      schemaType: string | null
      itemType: string | null
      customType: string | null
      allowedValues: unknown[] | null
    }>
    total: number
    startAt: number
    maxResults: number
  }
}

export interface JiraCountIssuesParams extends JiraConnectionParams {
  jql: string
}

export interface JiraCountIssuesResponse extends ToolResponse {
  output: {
    ts: string
    count: number
  }
}

export interface JiraGetCommentParams extends JiraConnectionParams {
  issueKey: string
  commentId: string
}

export interface JiraGetCommentResponse extends ToolResponse {
  output: {
    ts: string
    issueKey: string
    comment: Omit<JiraGetCommentsResponse['output']['comments'][number], 'author'> & {
      author: Pick<JiraUser, 'accountId' | 'displayName'>
    }
  }
}

export interface JiraListLabelsParams extends JiraPagedParams {
  query?: string
}

export interface JiraListLabelsResponse extends ToolResponse {
  output: {
    ts: string
    labels: string[]
  } & JiraPageOutput
}

export interface JiraFindAssignableUsersParams extends JiraConnectionParams {
  query: string
  issueKey?: string
  projectId?: string
  startAt?: number
  maxResults?: number
}

export interface JiraFindAssignableUsersResponse extends ToolResponse {
  output: {
    ts: string
    users: JiraUser[]
    total: number
  }
}

export type JiraGetCurrentUserParams = JiraConnectionParams

export interface JiraGetCurrentUserResponse extends ToolResponse {
  output: {
    ts: string
    user: JiraUser | null
  }
}

export interface JiraListFiltersParams extends JiraPagedParams {
  query?: string
  accountId?: string
}

export interface JiraListFiltersResponse extends ToolResponse {
  output: {
    ts: string
    filters: Array<{
      id: string
      name: string
      description: string | null
      jql: string | null
      owner: JiraUser | null
      favourite: boolean | null
      viewUrl: string | null
      self: string
    }>
  } & JiraPageOutput
}

export interface JiraUpdateSprintParams extends JiraConnectionParams {
  sprintId: number
  name?: string
  goal?: string
  state?: string
  startDate?: string
  endDate?: string
}

export interface JiraRawSprint {
  id?: number
  self?: string
  state?: string
  name?: string
  originBoardId?: number
  goal?: string
  startDate?: string
  endDate?: string
  completeDate?: string
}

export interface JiraSprint {
  id: number
  self: string | null
  state: string | null
  name: string | null
  originBoardId: number | null
  goal: string | null
  startDate: string | null
  endDate: string | null
  completeDate: string | null
}

export interface JiraUpdateSprintResponse extends ToolResponse {
  output: {
    ts: string
    sprint: JiraSprint
    success: boolean
  }
}

export interface JiraListBoardsParams extends JiraPagedParams {
  projectId?: string
  type?: string
  name?: string
}

export interface JiraListBoardsResponse extends ToolResponse {
  output: {
    ts: string
    boards: Array<{
      id: number
      name: string | null
      type: string | null
      isPrivate: boolean | null
      location: {
        displayName: string | null
        projectId: number | null
        projectKey: string | null
        projectName: string | null
        userAccountId: string | null
      } | null
      self: string | null
    }>
  } & JiraPageOutput
}

export interface JiraListSprintsParams extends JiraPagedParams {
  boardId: number
  state?: string
}

export interface JiraListSprintsResponse extends ToolResponse {
  output: {
    ts: string
    sprints: JiraSprint[]
  } & JiraPageOutput
}

export interface JiraGetSprintParams extends JiraConnectionParams {
  sprintId: number
}

export interface JiraGetSprintResponse extends ToolResponse {
  output: {
    ts: string
    sprint: JiraSprint
  }
}

export interface JiraMoveIssuesToSprintParams extends JiraConnectionParams {
  sprintId: number
  issueKeys: string[]
  rankBeforeIssue?: string
  rankAfterIssue?: string
}

export interface JiraMoveIssuesToSprintResponse extends ToolResponse {
  output: {
    ts: string
    sprintId: number
    issueKeys: string[]
    success: boolean
  }
}

export interface JiraBulkCreateIssuesParams extends JiraConnectionParams {
  projectId: string
  issues: Array<Record<string, unknown>> | string
}

export interface JiraBulkCreateIssuesResponse extends ToolResponse {
  output: {
    ts: string
    issues: Array<{ id: string; key: string; self: string; url: string }>
    errors: Array<{ index: number; status: number | null; message: string }>
    createdCount: number
    failedCount: number
  }
}
