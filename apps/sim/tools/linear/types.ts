import type { UserFile } from '@/executor/types'
import type { OutputProperty, ToolResponse } from '@/tools/types'

/**
 * Shared output property definitions for Linear API responses.
 * These are reusable across all Linear tools to ensure consistency.
 * Fields based on Linear GraphQL API schema.
 */

/**
 * Output definition for nested state objects in issue responses
 */
export const STATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'State ID' },
  name: { type: 'string', description: 'State name (e.g., "Todo", "In Progress")' },
  type: {
    type: 'string',
    description: 'State type (triage, backlog, unstarted, started, completed, canceled, duplicate)',
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete state object output definition
 */
export const STATE_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Workflow state/status',
  properties: STATE_OUTPUT_PROPERTIES,
}

/**
 * Output definition for nested assignee/user objects
 */
export const USER_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'User ID' },
  name: { type: 'string', description: 'User name' },
  email: { type: 'string', description: 'User email' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete user object output definition
 */
export const USER_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'User object',
  properties: USER_OUTPUT_PROPERTIES,
}

/**
 * Output definition for full user objects (list users, get viewer)
 */
export const USER_FULL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'User ID' },
  name: { type: 'string', description: 'User name' },
  email: { type: 'string', description: 'User email' },
  displayName: { type: 'string', description: 'Display name' },
  active: { type: 'boolean', description: 'Whether user is active' },
  admin: { type: 'boolean', description: 'Whether user is admin' },
  avatarUrl: { type: 'string', description: 'Avatar URL' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for nested team objects
 */
export const TEAM_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Team ID' },
  name: { type: 'string', description: 'Team name' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete team object output definition
 */
export const TEAM_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Team object',
  properties: TEAM_OUTPUT_PROPERTIES,
}

/**
 * Output definition for full team objects (list teams)
 */
export const TEAM_FULL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Team ID' },
  name: { type: 'string', description: 'Team name' },
  key: { type: 'string', description: 'Team key (used in issue identifiers)' },
  description: { type: 'string', description: 'Team description' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for nested label objects
 */
export const LABEL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Label ID' },
  name: { type: 'string', description: 'Label name' },
  color: { type: 'string', description: 'Label color (hex)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete labels array output definition
 */
export const LABELS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Issue labels',
  items: {
    type: 'object',
    properties: LABEL_OUTPUT_PROPERTIES,
  },
}

/**
 * Output definition for full label objects (list labels, create label)
 */
export const LABEL_FULL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Label ID' },
  name: { type: 'string', description: 'Label name' },
  color: { type: 'string', description: 'Label color (hex)' },
  description: { type: 'string', description: 'Label description' },
  isGroup: { type: 'boolean', description: 'Whether this label is a group' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
  team: TEAM_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for nested cycle objects
 */
export const CYCLE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Cycle ID' },
  number: { type: 'number', description: 'Cycle number' },
  name: { type: 'string', description: 'Cycle name' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete cycle object output definition
 */
export const CYCLE_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Cycle/sprint object',
  properties: CYCLE_OUTPUT_PROPERTIES,
}

/**
 * Output definition for full cycle objects (list cycles, get cycle)
 */
export const CYCLE_FULL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Cycle ID' },
  number: { type: 'number', description: 'Cycle number' },
  name: { type: 'string', description: 'Cycle name' },
  startsAt: { type: 'string', description: 'Start date (ISO 8601)' },
  endsAt: { type: 'string', description: 'End date (ISO 8601)' },
  completedAt: { type: 'string', description: 'Completion date (ISO 8601)' },
  progress: { type: 'number', description: 'Progress percentage (0-1)' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  team: TEAM_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for nested project objects
 */
export const PROJECT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project ID' },
  name: { type: 'string', description: 'Project name' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete project object output definition
 */
export const PROJECT_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Project object',
  properties: PROJECT_OUTPUT_PROPERTIES,
}

/**
 * Output definition for full project objects (list projects, get project, create project)
 */
export const PROJECT_FULL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project ID' },
  name: { type: 'string', description: 'Project name' },
  description: { type: 'string', description: 'Project description' },
  state: {
    type: 'string',
    description:
      'Deprecated project state (planned, started, paused, completed, canceled); prefer status',
  },
  status: {
    type: 'object',
    description: 'Current project status',
    optional: true,
    nullable: true,
    properties: {
      id: { type: 'string', description: 'Project status ID' },
      name: { type: 'string', description: 'Project status name' },
      type: {
        type: 'string',
        description: 'Status type (backlog, planned, started, paused, completed, canceled)',
      },
    },
  },
  priority: { type: 'number', description: 'Project priority (0-4)' },
  health: {
    type: 'string',
    description: 'Project health (onTrack, atRisk, offTrack)',
    nullable: true,
  },
  progress: { type: 'number', description: 'Completed share of the project scope (0-1)' },
  startDate: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
  targetDate: { type: 'string', description: 'Target date (YYYY-MM-DD)' },
  url: { type: 'string', description: 'Project URL' },
  lead: USER_OUTPUT,
  teams: {
    type: 'array',
    description: 'Associated teams',
    items: {
      type: 'object',
      properties: TEAM_OUTPUT_PROPERTIES,
    },
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for project objects that also carry lifecycle timestamps (get project, list projects)
 */
export const PROJECT_DETAIL_OUTPUT_PROPERTIES = {
  ...PROJECT_FULL_OUTPUT_PROPERTIES,
  completedAt: { type: 'string', description: 'Completion timestamp (ISO 8601)', nullable: true },
  canceledAt: { type: 'string', description: 'Cancellation timestamp (ISO 8601)', nullable: true },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** Output definition for a single project, with its overview */
export const PROJECT_OVERVIEW_OUTPUT_PROPERTIES = {
  ...PROJECT_DETAIL_OUTPUT_PROPERTIES,
  content: { type: 'string', description: 'Project overview (Markdown)', nullable: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for nested issue objects (minimal)
 */
export const ISSUE_MINIMAL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Issue ID' },
  title: { type: 'string', description: 'Issue title' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete issue minimal object output definition
 */
export const ISSUE_MINIMAL_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Issue object',
  properties: ISSUE_MINIMAL_OUTPUT_PROPERTIES,
}

/**
 * Output definition for full issue objects (get issue, create issue, update issue)
 */
export const ISSUE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Issue ID' },
  identifier: { type: 'string', description: 'Issue identifier (e.g., ENG-123)' },
  priorityLabel: { type: 'string', description: 'Priority name' },
  branchName: { type: 'string', description: 'Suggested git branch name' },
  startedAt: { type: 'string', description: 'When work started (ISO 8601)', nullable: true },
  creator: {
    type: 'object',
    description: 'User who created the issue',
    nullable: true,
    properties: USER_OUTPUT_PROPERTIES,
  },
  title: { type: 'string', description: 'Issue title' },
  description: { type: 'string', description: 'Issue description', nullable: true },
  priority: {
    type: 'number',
    description: 'Priority (0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low)',
  },
  estimate: { type: 'number', description: 'Estimate in points', nullable: true },
  url: { type: 'string', description: 'Issue URL' },
  dueDate: { type: 'string', description: 'Due date (YYYY-MM-DD)', nullable: true },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  completedAt: { type: 'string', description: 'Completion timestamp (ISO 8601)', nullable: true },
  canceledAt: { type: 'string', description: 'Cancellation timestamp (ISO 8601)', nullable: true },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)', nullable: true },
  state: STATE_OUTPUT,
  assignee: {
    type: 'object',
    description: 'Assigned user',
    nullable: true,
    properties: USER_OUTPUT_PROPERTIES,
  },
  teamId: { type: 'string', description: 'Team ID' },
  projectId: { type: 'string', description: 'Project ID', nullable: true },
  labels: LABELS_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for issue objects with cycle/parent info (create issue response)
 */
export const ISSUE_EXTENDED_OUTPUT_PROPERTIES = {
  ...ISSUE_OUTPUT_PROPERTIES,
  cycleId: { type: 'string', description: 'Cycle ID', nullable: true },
  cycleNumber: { type: 'number', description: 'Cycle number', nullable: true },
  cycleName: { type: 'string', description: 'Cycle name', nullable: true },
  parentId: { type: 'string', description: 'Parent issue ID', nullable: true },
  parentTitle: { type: 'string', description: 'Parent issue title', nullable: true },
  projectMilestoneId: { type: 'string', description: 'Project milestone ID', nullable: true },
  projectMilestoneName: { type: 'string', description: 'Project milestone name', nullable: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for comment objects
 */
export const COMMENT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Comment ID' },
  url: { type: 'string', description: 'Comment URL' },
  parentId: { type: 'string', description: 'Root comment ID when this is a reply', nullable: true },
  resolvedAt: {
    type: 'string',
    description: 'When the thread was resolved (ISO 8601)',
    nullable: true,
  },
  body: { type: 'string', description: 'Comment text (Markdown)' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  user: USER_OUTPUT,
  issue: ISSUE_MINIMAL_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for attachment objects
 */
export const ATTACHMENT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Attachment ID' },
  title: { type: 'string', description: 'Attachment title' },
  subtitle: { type: 'string', description: 'Attachment subtitle' },
  url: { type: 'string', description: 'Attachment URL' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for workflow state objects (full)
 */
export const WORKFLOW_STATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'State ID' },
  name: { type: 'string', description: 'State name (e.g., "Todo", "In Progress")' },
  description: { type: 'string', description: 'State description' },
  type: {
    type: 'string',
    description: 'State type (triage, backlog, unstarted, started, completed, canceled, duplicate)',
  },
  color: { type: 'string', description: 'State color (hex)' },
  position: { type: 'number', description: 'State position in workflow' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
  team: TEAM_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for customer objects
 */
export const CUSTOMER_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Customer ID' },
  name: { type: 'string', description: 'Customer name' },
  domains: {
    type: 'array',
    description: 'Associated domains',
    items: { type: 'string', description: 'Domain' },
  },
  externalIds: {
    type: 'array',
    description: 'External IDs from other systems',
    items: { type: 'string', description: 'External ID' },
  },
  logoUrl: { type: 'string', description: 'Logo URL' },
  slugId: { type: 'string', description: 'Unique URL slug' },
  approximateNeedCount: { type: 'number', description: 'Number of customer needs' },
  revenue: { type: 'number', description: 'Annual revenue' },
  size: { type: 'number', description: 'Organization size' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for customer status objects
 */
export const CUSTOMER_STATUS_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Customer status ID' },
  name: { type: 'string', description: 'Status name' },
  description: { type: 'string', description: 'Status description' },
  color: { type: 'string', description: 'Status color (hex)' },
  position: { type: 'number', description: 'Position in list' },
  type: { type: 'string', description: 'Status type (active, inactive)' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last updated timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for customer tier objects
 */
export const CUSTOMER_TIER_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Customer tier ID' },
  name: { type: 'string', description: 'Tier name' },
  displayName: { type: 'string', description: 'Display name' },
  description: { type: 'string', description: 'Tier description' },
  color: { type: 'string', description: 'Tier color (hex)' },
  position: { type: 'number', description: 'Position in list' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for project label objects
 */
export const PROJECT_LABEL_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project label ID' },
  name: { type: 'string', description: 'Label name' },
  description: { type: 'string', description: 'Label description' },
  color: { type: 'string', description: 'Label color (hex)' },
  isGroup: { type: 'boolean', description: 'Whether this label is a group' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for project milestone objects
 */
export const PROJECT_MILESTONE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project milestone ID' },
  name: { type: 'string', description: 'Milestone name' },
  description: { type: 'string', description: 'Milestone description' },
  projectId: { type: 'string', description: 'Project ID' },
  targetDate: { type: 'string', description: 'Target date (YYYY-MM-DD)' },
  progress: { type: 'number', description: 'Progress percentage (0-1)' },
  sortOrder: { type: 'number', description: 'Sort order within the project' },
  status: { type: 'string', description: 'Milestone status (done, next, overdue, unstarted)' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for project status objects
 */
export const PROJECT_STATUS_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project status ID' },
  name: { type: 'string', description: 'Status name' },
  description: { type: 'string', description: 'Status description' },
  color: { type: 'string', description: 'Status color (hex)' },
  indefinite: { type: 'boolean', description: 'Whether this status is indefinite' },
  position: { type: 'number', description: 'Position in list' },
  type: {
    type: 'string',
    description: 'Status type (backlog, planned, started, paused, completed, canceled)',
  },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last updated timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

/**
 * Pagination output properties for list endpoints
 */
export const PAGE_INFO_OUTPUT_PROPERTIES = {
  hasNextPage: { type: 'boolean', description: 'Whether there are more results' },
  endCursor: { type: 'string', description: 'Cursor for the next page', nullable: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete pagination output definition
 */
export const PAGE_INFO_OUTPUT = {
  type: 'object' as const,
  description: 'Pagination information',
  properties: PAGE_INFO_OUTPUT_PROPERTIES,
}

/**
 * Output definition for issue objects in list/read responses (includes team/project names)
 */
export const ISSUE_LIST_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Issue ID' },
  identifier: { type: 'string', description: 'Issue identifier (e.g., ENG-123)' },
  priorityLabel: { type: 'string', description: 'Priority name' },
  branchName: { type: 'string', description: 'Suggested git branch name' },
  startedAt: { type: 'string', description: 'When work started (ISO 8601)', nullable: true },
  creator: {
    type: 'object',
    description: 'User who created the issue',
    nullable: true,
    properties: USER_OUTPUT_PROPERTIES,
  },
  title: { type: 'string', description: 'Issue title' },
  description: { type: 'string', description: 'Issue description', nullable: true },
  priority: {
    type: 'number',
    description: 'Priority (0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low)',
  },
  estimate: { type: 'number', description: 'Estimate in points', nullable: true },
  url: { type: 'string', description: 'Issue URL' },
  dueDate: { type: 'string', description: 'Due date (YYYY-MM-DD)', nullable: true },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  completedAt: { type: 'string', description: 'Completion timestamp (ISO 8601)', nullable: true },
  canceledAt: { type: 'string', description: 'Cancellation timestamp (ISO 8601)', nullable: true },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)', nullable: true },
  state: STATE_OUTPUT,
  assignee: {
    type: 'object',
    description: 'Assigned user',
    nullable: true,
    properties: USER_OUTPUT_PROPERTIES,
  },
  teamId: { type: 'string', description: 'Team ID' },
  teamName: { type: 'string', description: 'Team name' },
  projectId: { type: 'string', description: 'Project ID', nullable: true },
  projectName: { type: 'string', description: 'Project name', nullable: true },
  cycleId: { type: 'string', description: 'Cycle ID', nullable: true },
  cycleNumber: { type: 'number', description: 'Cycle number', nullable: true },
  cycleName: { type: 'string', description: 'Cycle name', nullable: true },
  labels: LABELS_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/** Output definition for a related entity returned as its ID and name */
const NAMED_REFERENCE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'ID' },
  name: { type: 'string', description: 'Name' },
} as const satisfies Record<string, OutputProperty>

/** Output definition for a related issue */
const ISSUE_REFERENCE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Issue ID' },
  identifier: { type: 'string', description: 'Issue identifier (e.g., ENG-123)' },
  title: { type: 'string', description: 'Issue title' },
} as const satisfies Record<string, OutputProperty>

export const DOCUMENT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Document ID' },
  title: { type: 'string', description: 'Document title' },
  slugId: { type: 'string', description: 'Short ID used in the document URL' },
  url: { type: 'string', description: 'Document URL' },
  icon: { type: 'string', description: 'Document icon', nullable: true },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)', nullable: true },
  creator: {
    type: 'object',
    description: 'User who created the document',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  project: {
    type: 'object',
    description: 'Project that contains the document',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  team: {
    type: 'object',
    description: 'Team that contains the document',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  issue: {
    type: 'object',
    description: 'Issue that contains the document',
    nullable: true,
    properties: ISSUE_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const DOCUMENT_DETAIL_OUTPUT_PROPERTIES = {
  ...DOCUMENT_OUTPUT_PROPERTIES,
  content: { type: 'string', description: 'Document content (Markdown)', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const INITIATIVE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Initiative ID' },
  name: { type: 'string', description: 'Initiative name' },
  description: { type: 'string', description: 'Short summary', nullable: true },
  status: {
    type: 'string',
    description: 'Status (Proposed, Planned, Active, Completed, Canceled)',
  },
  health: { type: 'string', description: 'Health (onTrack, atRisk, offTrack)', nullable: true },
  priority: {
    type: 'number',
    description: 'Priority (0=No priority, 1=Urgent, 2=High, 3=Medium, 4=Low)',
  },
  targetDate: { type: 'string', description: 'Target date (YYYY-MM-DD)', nullable: true },
  url: { type: 'string', description: 'Initiative URL' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  startedAt: { type: 'string', description: 'Start timestamp (ISO 8601)', nullable: true },
  completedAt: { type: 'string', description: 'Completion timestamp (ISO 8601)', nullable: true },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)', nullable: true },
  owner: {
    type: 'object',
    description: 'Initiative owner',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  leadTeam: {
    type: 'object',
    description: 'Team that leads the initiative',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const INITIATIVE_DETAIL_OUTPUT_PROPERTIES = {
  ...INITIATIVE_OUTPUT_PROPERTIES,
  content: { type: 'string', description: 'Full overview (Markdown)', nullable: true },
  projects: {
    type: 'array',
    description: 'Projects in the initiative (up to 50)',
    items: { type: 'object', properties: NAMED_REFERENCE_OUTPUT_PROPERTIES },
  },
} as const satisfies Record<string, OutputProperty>

export const INITIATIVE_LINK_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Link ID, used to remove the project from the initiative' },
  initiative: {
    type: 'object',
    description: 'Linked initiative',
    properties: {
      id: { type: 'string', description: 'Initiative ID' },
      name: { type: 'string', description: 'Initiative name' },
      status: { type: 'string', description: 'Initiative status' },
    },
  },
} as const satisfies Record<string, OutputProperty>

/** Output definition for a project or initiative status update */
export const STATUS_UPDATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Update ID' },
  body: { type: 'string', description: 'Update message (Markdown)' },
  health: { type: 'string', description: 'Health (onTrack, atRisk, offTrack)' },
  url: { type: 'string', description: 'Update URL' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  user: {
    type: 'object',
    description: 'User who posted the update',
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const ISSUE_HISTORY_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'History entry ID' },
  createdAt: { type: 'string', description: 'When the change happened (ISO 8601)' },
  actor: {
    type: 'object',
    description: 'User who made the change',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  fromState: {
    type: 'object',
    description: 'Previous workflow state',
    nullable: true,
    properties: STATE_OUTPUT_PROPERTIES,
  },
  toState: {
    type: 'object',
    description: 'New workflow state',
    nullable: true,
    properties: STATE_OUTPUT_PROPERTIES,
  },
  fromAssignee: {
    type: 'object',
    description: 'Previous assignee',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  toAssignee: {
    type: 'object',
    description: 'New assignee',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  fromProject: {
    type: 'object',
    description: 'Previous project',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  toProject: {
    type: 'object',
    description: 'New project',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  fromCycle: {
    type: 'object',
    description: 'Previous cycle',
    nullable: true,
    properties: CYCLE_OUTPUT_PROPERTIES,
  },
  toCycle: {
    type: 'object',
    description: 'New cycle',
    nullable: true,
    properties: CYCLE_OUTPUT_PROPERTIES,
  },
  fromPriority: { type: 'number', description: 'Previous priority', nullable: true },
  toPriority: { type: 'number', description: 'New priority', nullable: true },
  fromEstimate: { type: 'number', description: 'Previous estimate', nullable: true },
  toEstimate: { type: 'number', description: 'New estimate', nullable: true },
  fromDueDate: { type: 'string', description: 'Previous due date', nullable: true },
  toDueDate: { type: 'string', description: 'New due date', nullable: true },
  fromTitle: { type: 'string', description: 'Previous title', nullable: true },
  toTitle: { type: 'string', description: 'New title', nullable: true },
  addedLabelIds: {
    type: 'array',
    description: 'IDs of added labels',
    nullable: true,
    items: { type: 'string', description: 'Label ID' },
  },
  removedLabelIds: {
    type: 'array',
    description: 'IDs of removed labels',
    nullable: true,
    items: { type: 'string', description: 'Label ID' },
  },
  updatedDescription: {
    type: 'boolean',
    description: 'Whether the description changed',
    nullable: true,
  },
  archived: {
    type: 'boolean',
    description: 'Whether the issue was archived (true) or restored (false)',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const THREAD_COMMENT_OUTPUT_PROPERTIES = {
  ...COMMENT_OUTPUT_PROPERTIES,
  resolvingUser: {
    type: 'object',
    description: 'User who resolved the thread',
    nullable: true,
    properties: USER_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const REACTION_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Reaction ID' },
  emoji: { type: 'string', description: 'Emoji name' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  user: {
    type: 'object',
    description: 'User who reacted',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const LINKED_ATTACHMENT_OUTPUT_PROPERTIES = {
  ...ATTACHMENT_OUTPUT_PROPERTIES,
  sourceType: {
    type: 'string',
    description: 'Source integration (e.g., github, slack)',
    nullable: true,
  },
  issue: {
    type: 'object',
    description: 'Issue the attachment belongs to',
    properties: ISSUE_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const CYCLE_DETAIL_OUTPUT_PROPERTIES = {
  ...CYCLE_FULL_OUTPUT_PROPERTIES,
  description: { type: 'string', description: 'Cycle description', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const PROJECT_SUMMARY_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project ID' },
  name: { type: 'string', description: 'Project name' },
  description: { type: 'string', description: 'Project description' },
  status: {
    type: 'object',
    description: 'Current project status',
    properties: STATE_OUTPUT_PROPERTIES,
  },
  priority: { type: 'number', description: 'Project priority (0-4)' },
  health: { type: 'string', description: 'Health (onTrack, atRisk, offTrack)', nullable: true },
  progress: { type: 'number', description: 'Completed share of the project scope (0-1)' },
  startDate: { type: 'string', description: 'Start date (YYYY-MM-DD)', nullable: true },
  targetDate: { type: 'string', description: 'Target date (YYYY-MM-DD)', nullable: true },
  url: { type: 'string', description: 'Project URL' },
  lead: {
    type: 'object',
    description: 'Project lead',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const USER_DETAIL_OUTPUT_PROPERTIES = {
  ...USER_FULL_OUTPUT_PROPERTIES,
  guest: { type: 'boolean', description: 'Whether the user is a guest' },
  title: { type: 'string', description: 'Job title', nullable: true },
  timezone: { type: 'string', description: 'Time zone', nullable: true },
  url: { type: 'string', description: 'Profile URL' },
} as const satisfies Record<string, OutputProperty>

export const TEAM_DETAIL_OUTPUT_PROPERTIES = {
  ...TEAM_FULL_OUTPUT_PROPERTIES,
  visibility: { type: 'string', description: 'Team visibility' },
  timezone: { type: 'string', description: 'Time zone' },
  cyclesEnabled: { type: 'boolean', description: 'Whether the team uses cycles' },
  triageEnabled: { type: 'boolean', description: 'Whether triage is on' },
  issueEstimationType: {
    type: 'string',
    description: 'Estimate scale (e.g., notUsed, fibonacci, tShirt)',
  },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)', nullable: true },
  parent: {
    type: 'object',
    description: 'Parent team',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  activeCycle: {
    type: 'object',
    description: 'Active cycle',
    nullable: true,
    properties: CYCLE_OUTPUT_PROPERTIES,
  },
  defaultIssueState: {
    type: 'object',
    description: 'State new issues start in',
    nullable: true,
    properties: STATE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const WORKSPACE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Workspace ID' },
  name: { type: 'string', description: 'Workspace name' },
  urlKey: { type: 'string', description: 'Workspace key in Linear URLs' },
  logoUrl: { type: 'string', description: 'Logo URL', nullable: true },
  userCount: { type: 'number', description: 'Number of users' },
  createdIssueCount: { type: 'number', description: 'Number of issues ever created' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
} as const satisfies Record<string, OutputProperty>

export const CUSTOMER_RECORD_OUTPUT_PROPERTIES = {
  ...CUSTOMER_OUTPUT_PROPERTIES,
  url: { type: 'string', description: 'Customer URL' },
} as const satisfies Record<string, OutputProperty>

export const CUSTOM_VIEW_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Custom view ID' },
  name: { type: 'string', description: 'View name' },
  description: { type: 'string', description: 'View description', nullable: true },
  modelName: { type: 'string', description: 'What the view lists (e.g., Issue, Project)' },
  shared: { type: 'boolean', description: 'Whether the view is shared' },
  slugId: { type: 'string', description: 'Short ID used in the view URL' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  owner: {
    type: 'object',
    description: 'View owner',
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
  team: {
    type: 'object',
    description: 'Team the view belongs to',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const TEMPLATE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Template ID' },
  name: { type: 'string', description: 'Template name' },
  description: { type: 'string', description: 'Template description', nullable: true },
  type: { type: 'string', description: 'Template type (e.g., issue, project, document)' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  team: {
    type: 'object',
    description: 'Team the template belongs to',
    nullable: true,
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const RELEASE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Release ID' },
  name: { type: 'string', description: 'Release name' },
  version: { type: 'string', description: 'Version label', nullable: true },
  description: { type: 'string', description: 'Release description', nullable: true },
  url: { type: 'string', description: 'Release URL' },
  commitSha: { type: 'string', description: 'Commit SHA', nullable: true },
  startDate: { type: 'string', description: 'Planned start date (YYYY-MM-DD)', nullable: true },
  targetDate: {
    type: 'string',
    description: 'Planned completion date (YYYY-MM-DD)',
    nullable: true,
  },
  startedAt: { type: 'string', description: 'Start timestamp (ISO 8601)', nullable: true },
  completedAt: { type: 'string', description: 'Completion timestamp (ISO 8601)', nullable: true },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  archivedAt: { type: 'string', description: 'Archive timestamp (ISO 8601)', nullable: true },
  stage: {
    type: 'object',
    description: 'Current pipeline stage',
    properties: {
      id: { type: 'string', description: 'Stage ID' },
      name: { type: 'string', description: 'Stage name' },
      type: { type: 'string', description: 'Stage type (planned, started, completed, canceled)' },
    },
  },
  pipeline: {
    type: 'object',
    description: 'Release pipeline',
    properties: NAMED_REFERENCE_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, OutputProperty>

export const RELEASE_DETAIL_OUTPUT_PROPERTIES = {
  ...RELEASE_OUTPUT_PROPERTIES,
  issueCount: { type: 'number', description: 'Number of issues in the release' },
  issues: {
    type: 'array',
    description: 'Issues in the release (up to 100)',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Issue ID' },
        identifier: { type: 'string', description: 'Issue identifier (e.g., ENG-123)' },
        title: { type: 'string', description: 'Issue title' },
        url: { type: 'string', description: 'Issue URL' },
        state: STATE_OUTPUT,
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const RELEASE_PIPELINE_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Pipeline ID' },
  name: { type: 'string', description: 'Pipeline name' },
  slugId: { type: 'string', description: 'Pipeline slug' },
  type: { type: 'string', description: 'Pipeline type (continuous, scheduled)' },
  isProduction: { type: 'boolean', description: 'Whether the pipeline targets production' },
  url: { type: 'string', description: 'Pipeline URL' },
  createdAt: { type: 'string', description: 'Creation timestamp (ISO 8601)' },
  updatedAt: { type: 'string', description: 'Last update timestamp (ISO 8601)' },
  stages: {
    type: 'array',
    description: 'Pipeline stages (up to 20)',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Stage ID' },
        name: { type: 'string', description: 'Stage name' },
        type: { type: 'string', description: 'Stage type (planned, started, completed, canceled)' },
        position: { type: 'number', description: 'Stage position' },
      },
    },
  },
} as const satisfies Record<string, OutputProperty>

interface LinearIssue {
  id: string
  identifier?: string
  priorityLabel?: string
  branchName?: string
  startedAt?: string | null
  creator?: { id: string; name: string; email: string } | null
  title: string
  description?: string
  state?: {
    id: string
    name: string
    type: string
  }
  assignee?: {
    id: string
    name: string
    email: string
  }
  priority?: number
  estimate?: number
  teamId?: string
  projectId?: string
  labels?: Array<{
    id: string
    name: string
    color: string
  }>
  createdAt?: string
  updatedAt?: string
  completedAt?: string
  canceledAt?: string
  archivedAt?: string
  url?: string
}

interface LinearComment {
  id: string
  body: string
  createdAt: string
  updatedAt?: string
  user: {
    id: string
    name: string
    email?: string
  }
  issue?: {
    id: string
    title: string
  }
}

interface LinearProject {
  content?: string | null
  health?: string | null
  progress?: number
  id: string
  name: string
  description?: string
  state: string
  priority: number
  startDate?: string
  targetDate?: string
  completedAt?: string
  canceledAt?: string
  archivedAt?: string
  lead?: {
    id: string
    name: string
  }
  teams?: Array<{
    id: string
    name: string
  }>
  url?: string
}

interface LinearUser {
  id: string
  name: string
  email: string
  displayName: string
  active: boolean
  admin: boolean
  avatarUrl?: string
}

interface LinearTeam {
  id: string
  name: string
  key: string
  description?: string
}

interface LinearLabel {
  id: string
  name: string
  color: string
  description?: string
  isGroup: boolean
  createdAt: string
  updatedAt: string
  archivedAt?: string
  team?: {
    id: string
    name: string
  }
}

interface LinearWorkflowState {
  id: string
  name: string
  description?: string
  type: string
  color: string
  position: number
  createdAt: string
  updatedAt: string
  archivedAt?: string
  team: {
    id: string
    name: string
  }
}

interface LinearCycle {
  id: string
  number: number
  name?: string
  startsAt: string
  endsAt: string
  completedAt?: string
  progress: number
  createdAt: string
  team: {
    id: string
    name: string
  }
}

export interface LinearReadIssuesParams {
  teamId?: string
  projectId?: string
  assigneeId?: string
  stateId?: string
  priority?: number
  labelIds?: string[]
  cycleId?: string
  parentId?: string
  creatorId?: string
  stateType?: string
  createdAfter?: string
  updatedAfter?: string
  completedAfter?: string
  dueBefore?: string
  includeArchived?: boolean
  first?: number
  after?: string
  orderBy?: 'createdAt' | 'updatedAt'
  accessToken?: string
}

export interface LinearGetIssueParams {
  issueId: string
  accessToken?: string
}

export interface LinearCreateIssueParams {
  teamId: string
  projectId?: string
  title: string
  description?: string
  stateId?: string
  assigneeId?: string
  priority?: number
  estimate?: number
  labelIds?: string[]
  cycleId?: string
  parentId?: string
  dueDate?: string
  subscriberIds?: string[]
  projectMilestoneId?: string
  delegateId?: string
  templateId?: string
  releaseIds?: string[]
  accessToken?: string
}

/** The changes an issue update or batch update can make. */
export interface LinearIssueUpdateFields {
  title?: string
  description?: string
  stateId?: string
  assigneeId?: string
  priority?: number
  estimate?: number
  labelIds?: string[]
  projectId?: string
  cycleId?: string
  parentId?: string
  dueDate?: string
  addedLabelIds?: string[]
  removedLabelIds?: string[]
  projectMilestoneId?: string
  delegateId?: string
  snoozedUntilAt?: string
  addedReleaseIds?: string[]
  removedReleaseIds?: string[]
  moveToTeamId?: string
}

export interface LinearUpdateIssueParams extends LinearIssueUpdateFields {
  issueId: string
  accessToken?: string
}

export interface LinearArchiveIssueParams {
  issueId: string
  accessToken?: string
}

export interface LinearUnarchiveIssueParams {
  issueId: string
  accessToken?: string
}

export interface LinearDeleteIssueParams {
  issueId: string
  accessToken?: string
}

export interface LinearAddLabelToIssueParams {
  issueId: string
  labelId: string
  accessToken?: string
}

export interface LinearRemoveLabelFromIssueParams {
  issueId: string
  labelId: string
  accessToken?: string
}

export interface LinearSearchIssuesParams {
  query: string
  teamId?: string
  includeArchived?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearCreateCommentParams {
  issueId: string
  body: string
  parentId?: string
  accessToken?: string
}

export interface LinearUpdateCommentParams {
  commentId: string
  body: string
  accessToken?: string
}

export interface LinearDeleteCommentParams {
  commentId: string
  accessToken?: string
}

export interface LinearListCommentsParams {
  issueId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListProjectsParams {
  nameFilter?: string
  teamId?: string
  includeArchived?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearGetProjectParams {
  projectId: string
  accessToken?: string
}

export interface LinearCreateProjectParams {
  teamId: string
  name: string
  content?: string
  statusId?: string
  memberIds?: string[]
  projectLabelIds?: string[]
  description?: string
  leadId?: string
  startDate?: string
  targetDate?: string
  priority?: number
  accessToken?: string
}

export interface LinearUpdateProjectParams {
  projectId: string
  content?: string
  memberIds?: string[]
  projectLabelIds?: string[]
  name?: string
  description?: string
  state?: string
  statusId?: string
  leadId?: string
  startDate?: string
  targetDate?: string
  priority?: number
  accessToken?: string
}

export interface LinearArchiveProjectParams {
  projectId: string
  accessToken?: string
}

export interface LinearListUsersParams {
  nameFilter?: string
  includeDisabled?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListTeamsParams {
  nameFilter?: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearGetViewerParams {
  accessToken?: string
}

export interface LinearListLabelsParams {
  nameFilter?: string
  teamId?: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearCreateLabelParams {
  name: string
  color?: string
  description?: string
  teamId?: string
  accessToken?: string
}

export interface LinearUpdateLabelParams {
  labelId: string
  name?: string
  color?: string
  description?: string
  accessToken?: string
}

export interface LinearArchiveLabelParams {
  labelId: string
  accessToken?: string
}

export interface LinearListWorkflowStatesParams {
  teamId?: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearCreateWorkflowStateParams {
  teamId: string
  name: string
  color?: string
  type: string
  description?: string
  position?: number
  accessToken?: string
}

export interface LinearUpdateWorkflowStateParams {
  stateId: string
  name?: string
  color?: string
  description?: string
  position?: number
  accessToken?: string
}

export interface LinearListCyclesParams {
  teamId?: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearGetCycleParams {
  cycleId: string
  accessToken?: string
}

export interface LinearCreateCycleParams {
  teamId: string
  startsAt: string
  endsAt: string
  name?: string
  accessToken?: string
}

export interface LinearGetActiveCycleParams {
  teamId: string
  accessToken?: string
}

export interface LinearCreateAttachmentParams {
  issueId: string
  url?: string
  file?: UserFile
  title?: string
  subtitle?: string
  accessToken?: string
}

export interface LinearListAttachmentsParams {
  issueId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearUpdateAttachmentParams {
  attachmentId: string
  title: string
  subtitle?: string
  accessToken?: string
}

export interface LinearDeleteAttachmentParams {
  attachmentId: string
  accessToken?: string
}

export interface LinearCreateIssueRelationParams {
  issueId: string
  relatedIssueId: string
  type: string
  accessToken?: string
}

export interface LinearListIssueRelationsParams {
  issueId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearDeleteIssueRelationParams {
  relationId: string
  accessToken?: string
}

export interface LinearCreateFavoriteParams {
  issueId?: string
  projectId?: string
  cycleId?: string
  labelId?: string
  accessToken?: string
}

export interface LinearListFavoritesParams {
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearCreateProjectUpdateParams {
  projectId: string
  body: string
  health?: string
  accessToken?: string
}

export interface LinearListProjectUpdatesParams {
  projectId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListNotificationsParams {
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearUpdateNotificationParams {
  notificationId: string
  readAt?: string
  accessToken?: string
}

export interface LinearReadIssuesResponse extends ToolResponse {
  output: {
    issues?: LinearIssue[]
  }
}

export interface LinearGetIssueResponse extends ToolResponse {
  output: {
    issue?: LinearIssue
  }
}

export interface LinearCreateIssueResponse extends ToolResponse {
  output: {
    issue?: LinearIssue
  }
}

export interface LinearUpdateIssueResponse extends ToolResponse {
  output: {
    issue?: LinearIssue
  }
}

export interface LinearArchiveIssueResponse extends ToolResponse {
  output: {
    success?: boolean
    issueId?: string
  }
}

export interface LinearUnarchiveIssueResponse extends ToolResponse {
  output: {
    success?: boolean
    issueId?: string
  }
}

export interface LinearDeleteIssueResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearAddLabelResponse extends ToolResponse {
  output: {
    success?: boolean
    issueId?: string
  }
}

export interface LinearRemoveLabelResponse extends ToolResponse {
  output: {
    success?: boolean
    issueId?: string
  }
}

export interface LinearSearchIssuesResponse extends ToolResponse {
  output: {
    issues?: LinearIssue[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearCreateCommentResponse extends ToolResponse {
  output: {
    comment?: LinearComment
  }
}

export interface LinearUpdateCommentResponse extends ToolResponse {
  output: {
    comment?: LinearComment
  }
}

export interface LinearDeleteCommentResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearListCommentsResponse extends ToolResponse {
  output: {
    comments?: LinearComment[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearListProjectsResponse extends ToolResponse {
  output: {
    projects?: LinearProject[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearGetProjectResponse extends ToolResponse {
  output: {
    project?: LinearProject
  }
}

export interface LinearCreateProjectResponse extends ToolResponse {
  output: {
    project?: LinearProject
  }
}

export interface LinearUpdateProjectResponse extends ToolResponse {
  output: {
    project?: LinearProject
  }
}

export interface LinearArchiveProjectResponse extends ToolResponse {
  output: {
    success?: boolean
    projectId?: string
  }
}

export interface LinearListUsersResponse extends ToolResponse {
  output: {
    users?: LinearUser[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearListTeamsResponse extends ToolResponse {
  output: {
    teams?: LinearTeam[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearGetViewerResponse extends ToolResponse {
  output: {
    user?: LinearUser
  }
}

export interface LinearListLabelsResponse extends ToolResponse {
  output: {
    labels?: LinearLabel[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearCreateLabelResponse extends ToolResponse {
  output: {
    label?: LinearLabel
  }
}

export interface LinearUpdateLabelResponse extends ToolResponse {
  output: {
    label?: LinearLabel
  }
}

export interface LinearArchiveLabelResponse extends ToolResponse {
  output: {
    success?: boolean
    labelId?: string
  }
}

export interface LinearListWorkflowStatesResponse extends ToolResponse {
  output: {
    states?: LinearWorkflowState[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearCreateWorkflowStateResponse extends ToolResponse {
  output: {
    state?: LinearWorkflowState
  }
}

export interface LinearUpdateWorkflowStateResponse extends ToolResponse {
  output: {
    state?: LinearWorkflowState
  }
}

export interface LinearListCyclesResponse extends ToolResponse {
  output: {
    cycles?: LinearCycle[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearGetCycleResponse extends ToolResponse {
  output: {
    cycle?: LinearCycle
  }
}

export interface LinearCreateCycleResponse extends ToolResponse {
  output: {
    cycle?: LinearCycle
  }
}

export interface LinearGetActiveCycleResponse extends ToolResponse {
  output: {
    cycle?: LinearCycle | null
  }
}

interface LinearAttachment {
  id: string
  title?: string
  subtitle?: string
  url: string
  createdAt: string
  updatedAt: string
}

export interface LinearCreateAttachmentResponse extends ToolResponse {
  output: {
    attachment?: LinearAttachment
  }
}

export interface LinearListAttachmentsResponse extends ToolResponse {
  output: {
    attachments?: LinearAttachment[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearUpdateAttachmentResponse extends ToolResponse {
  output: {
    attachment?: LinearAttachment
  }
}

export interface LinearDeleteAttachmentResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

interface LinearIssueRelation {
  id: string
  type: string
  issue: {
    id: string
    title: string
  }
  relatedIssue: {
    id: string
    title: string
  }
}

export interface LinearCreateIssueRelationResponse extends ToolResponse {
  output: {
    relation?: LinearIssueRelation
  }
}

export interface LinearListIssueRelationsResponse extends ToolResponse {
  output: {
    relations?: LinearIssueRelation[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearDeleteIssueRelationResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

interface LinearFavorite {
  id: string
  type: string
  issue?: {
    id: string
    title: string
  }
  project?: {
    id: string
    name: string
  }
  cycle?: {
    id: string
    name: string
  }
}

export interface LinearCreateFavoriteResponse extends ToolResponse {
  output: {
    favorite?: LinearFavorite
  }
}

export interface LinearListFavoritesResponse extends ToolResponse {
  output: {
    favorites?: LinearFavorite[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

interface LinearProjectUpdate {
  id: string
  body: string
  health: string
  createdAt: string
  user: {
    id: string
    name: string
  }
}

export interface LinearCreateProjectUpdateResponse extends ToolResponse {
  output: {
    update?: LinearProjectUpdate
  }
}

export interface LinearListProjectUpdatesResponse extends ToolResponse {
  output: {
    updates?: LinearProjectUpdate[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

interface LinearNotification {
  id: string
  type: string
  createdAt: string
  readAt?: string
  issue?: {
    id: string
    title: string
  }
}

export interface LinearListNotificationsResponse extends ToolResponse {
  output: {
    notifications?: LinearNotification[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearUpdateNotificationResponse extends ToolResponse {
  output: {
    notification?: LinearNotification
  }
}

interface LinearCustomer {
  id: string
  name: string
  domains: string[]
  externalIds: string[]
  logoUrl?: string
  slugId: string
  approximateNeedCount: number
  revenue?: number
  size?: number
  createdAt: string
  updatedAt: string
  archivedAt?: string
}

export interface LinearCreateCustomerParams {
  name: string
  domains?: string[]
  externalIds?: string[]
  logoUrl?: string
  ownerId?: string
  revenue?: number
  size?: number
  statusId?: string
  tierId?: string
  accessToken?: string
}

export interface LinearCreateCustomerResponse extends ToolResponse {
  output: {
    customer?: LinearCustomer
  }
}

export interface LinearListCustomersParams {
  nameFilter?: string
  first?: number
  after?: string
  includeArchived?: boolean
  accessToken?: string
}

export interface LinearListCustomersResponse extends ToolResponse {
  output: {
    customers?: LinearCustomer[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

interface LinearCustomerNeed {
  id: string
  body?: string
  priority: number
  createdAt: string
  updatedAt: string
  archivedAt?: string
  customer?: {
    id: string
    name: string
  }
  issue?: {
    id: string
    title: string
  }
  project?: {
    id: string
    name: string
  }
  creator?: {
    id: string
    name: string
  }
  url?: string
}

export interface LinearCreateCustomerRequestParams {
  customerId: string
  body?: string
  priority?: number
  issueId?: string
  projectId?: string
  accessToken?: string
}

export interface LinearCreateCustomerRequestResponse extends ToolResponse {
  output: {
    customerNeed?: LinearCustomerNeed
  }
}

export interface LinearUpdateCustomerRequestParams {
  customerNeedId: string
  body?: string
  priority?: number
  customerId?: string
  issueId?: string
  projectId?: string
  accessToken?: string
}

export interface LinearUpdateCustomerRequestResponse extends ToolResponse {
  output: {
    customerNeed?: LinearCustomerNeed
  }
}

export interface LinearListCustomerRequestsParams {
  customerId?: string
  issueId?: string
  projectId?: string
  first?: number
  after?: string
  includeArchived?: boolean
  accessToken?: string
}

export interface LinearListCustomerRequestsResponse extends ToolResponse {
  output: {
    customerNeeds?: LinearCustomerNeed[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearGetCustomerParams {
  customerId: string
  accessToken?: string
}

export interface LinearGetCustomerResponse extends ToolResponse {
  output: {
    customer?: LinearCustomer
  }
}

export interface LinearUpdateCustomerParams {
  customerId: string
  name?: string
  domains?: string[]
  externalIds?: string[]
  logoUrl?: string
  ownerId?: string
  revenue?: number
  size?: number
  statusId?: string
  tierId?: string
  accessToken?: string
}

export interface LinearUpdateCustomerResponse extends ToolResponse {
  output: {
    customer?: LinearCustomer
  }
}

export interface LinearDeleteCustomerParams {
  customerId: string
  accessToken?: string
}

export interface LinearDeleteCustomerResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearMergeCustomersParams {
  sourceCustomerId: string
  targetCustomerId: string
  accessToken?: string
}

export interface LinearMergeCustomersResponse extends ToolResponse {
  output: {
    customer?: LinearCustomer
  }
}

interface LinearCustomerStatus {
  id: string
  name: string
  description?: string
  color: string
  position: number
  type: string
  createdAt: string
  updatedAt: string
  archivedAt?: string
}

export interface LinearCreateCustomerStatusParams {
  name: string
  color: string
  displayName?: string
  description?: string
  position?: number
  accessToken?: string
}

export interface LinearCreateCustomerStatusResponse extends ToolResponse {
  output: {
    customerStatus?: LinearCustomerStatus
  }
}

export interface LinearUpdateCustomerStatusParams {
  statusId: string
  name?: string
  color?: string
  displayName?: string
  description?: string
  position?: number
  accessToken?: string
}

export interface LinearUpdateCustomerStatusResponse extends ToolResponse {
  output: {
    customerStatus?: LinearCustomerStatus
  }
}

export interface LinearDeleteCustomerStatusParams {
  statusId: string
  accessToken?: string
}

export interface LinearDeleteCustomerStatusResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearListCustomerStatusesParams {
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListCustomerStatusesResponse extends ToolResponse {
  output: {
    customerStatuses?: LinearCustomerStatus[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

interface LinearCustomerTier {
  id: string
  name: string
  displayName: string
  description?: string
  color: string
  position: number
  createdAt: string
  archivedAt?: string
}

export interface LinearCreateCustomerTierParams {
  name: string
  color: string
  displayName?: string
  description?: string
  position?: number
  accessToken?: string
}

export interface LinearCreateCustomerTierResponse extends ToolResponse {
  output: {
    customerTier?: LinearCustomerTier
  }
}

export interface LinearUpdateCustomerTierParams {
  tierId: string
  name?: string
  color?: string
  displayName?: string
  description?: string
  position?: number
  accessToken?: string
}

export interface LinearUpdateCustomerTierResponse extends ToolResponse {
  output: {
    customerTier?: LinearCustomerTier
  }
}

export interface LinearDeleteCustomerTierParams {
  tierId: string
  accessToken?: string
}

export interface LinearDeleteCustomerTierResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearListCustomerTiersParams {
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListCustomerTiersResponse extends ToolResponse {
  output: {
    customerTiers?: LinearCustomerTier[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

interface LinearProjectLabel {
  id: string
  name: string
  description?: string
  color?: string
  isGroup: boolean
  createdAt: string
  updatedAt: string
  archivedAt?: string
}

export interface LinearCreateProjectLabelParams {
  name: string
  color?: string
  description?: string
  isGroup?: boolean
  parentId?: string
  accessToken?: string
}

export interface LinearCreateProjectLabelResponse extends ToolResponse {
  output: {
    projectLabel?: LinearProjectLabel
  }
}

export interface LinearUpdateProjectLabelParams {
  labelId: string
  name?: string
  color?: string
  description?: string
  accessToken?: string
}

export interface LinearUpdateProjectLabelResponse extends ToolResponse {
  output: {
    projectLabel?: LinearProjectLabel
  }
}

export interface LinearDeleteProjectLabelParams {
  labelId: string
  accessToken?: string
}

export interface LinearDeleteProjectLabelResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearListProjectLabelsParams {
  projectId?: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListProjectLabelsResponse extends ToolResponse {
  output: {
    projectLabels?: LinearProjectLabel[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearAddLabelToProjectParams {
  projectId: string
  labelId: string
  accessToken?: string
}

export interface LinearAddLabelToProjectResponse extends ToolResponse {
  output: {
    success?: boolean
    projectId?: string
  }
}

export interface LinearRemoveLabelFromProjectParams {
  projectId: string
  labelId: string
  accessToken?: string
}

export interface LinearRemoveLabelFromProjectResponse extends ToolResponse {
  output: {
    success?: boolean
    projectId?: string
  }
}

interface LinearProjectMilestone {
  id: string
  name: string
  description?: string
  projectId: string
  targetDate?: string
  progress: number
  sortOrder: number
  status: string
  createdAt: string
  archivedAt?: string
}

export interface LinearCreateProjectMilestoneParams {
  projectId: string
  name: string
  description?: string
  targetDate?: string
  accessToken?: string
}

export interface LinearCreateProjectMilestoneResponse extends ToolResponse {
  output: {
    projectMilestone?: LinearProjectMilestone
  }
}

export interface LinearUpdateProjectMilestoneParams {
  milestoneId: string
  name?: string
  description?: string
  targetDate?: string
  accessToken?: string
}

export interface LinearUpdateProjectMilestoneResponse extends ToolResponse {
  output: {
    projectMilestone?: LinearProjectMilestone
  }
}

export interface LinearDeleteProjectMilestoneParams {
  milestoneId: string
  accessToken?: string
}

export interface LinearDeleteProjectMilestoneResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearListProjectMilestonesParams {
  projectId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListProjectMilestonesResponse extends ToolResponse {
  output: {
    projectMilestones?: LinearProjectMilestone[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

interface LinearProjectStatus {
  id: string
  name: string
  description?: string
  color: string
  indefinite: boolean
  position: number
  type: string
  createdAt: string
  updatedAt: string
  archivedAt?: string
}

export interface LinearCreateProjectStatusParams {
  name: string
  type: 'backlog' | 'planned' | 'started' | 'paused' | 'completed' | 'canceled'
  color: string
  position: number
  description?: string
  indefinite?: boolean
  accessToken?: string
}

export interface LinearCreateProjectStatusResponse extends ToolResponse {
  output: {
    projectStatus?: LinearProjectStatus
  }
}

export interface LinearUpdateProjectStatusParams {
  statusId: string
  name?: string
  color?: string
  description?: string
  indefinite?: boolean
  position?: number
  accessToken?: string
}

export interface LinearUpdateProjectStatusResponse extends ToolResponse {
  output: {
    projectStatus?: LinearProjectStatus
  }
}

export interface LinearDeleteProjectStatusParams {
  statusId: string
  accessToken?: string
}

export interface LinearDeleteProjectStatusResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

export interface LinearListProjectStatusesParams {
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListProjectStatusesResponse extends ToolResponse {
  output: {
    projectStatuses?: LinearProjectStatus[]
    pageInfo?: {
      hasNextPage: boolean
      endCursor?: string
    }
  }
}

export interface LinearDeleteProjectParams {
  projectId: string
  accessToken?: string
}

export interface LinearDeleteProjectResponse extends ToolResponse {
  output: {
    success?: boolean
  }
}

interface LinearPageInfo {
  hasNextPage: boolean
  endCursor: string | null
}

export interface LinearConnection<T> {
  nodes: T[]
  pageInfo: LinearPageInfo
}

interface LinearReference {
  id: string
  name: string
}

interface LinearStateReference extends LinearReference {
  type: string
}

interface LinearUserReference extends LinearReference {
  email: string
}

interface LinearCycleReference {
  id: string
  number: number
  name: string | null
}

interface LinearIssueReference {
  id: string
  identifier: string
  title: string
}

export interface LinearIssueRecord {
  id: string
  identifier: string
  title: string
  description: string | null
  priority: number
  priorityLabel: string
  estimate: number | null
  url: string
  branchName: string
  dueDate: string | null
  createdAt: string
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  canceledAt: string | null
  archivedAt: string | null
  state: LinearStateReference
  assignee: LinearUserReference | null
  creator: LinearUserReference | null
  teamId: string | null
  teamName: string | null
  projectId: string | null
  projectName: string | null
  cycleId: string | null
  cycleNumber: number | null
  cycleName: string | null
  labels: Array<{ id: string; name: string; color: string }>
}

export interface LinearDocument {
  id: string
  title: string
  slugId: string
  url: string
  icon: string | null
  content?: string | null
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  creator: LinearReference | null
  project: LinearReference | null
  team: LinearReference | null
  issue: LinearIssueReference | null
}

export interface LinearInitiative {
  id: string
  name: string
  description: string | null
  status: string
  health: string | null
  priority: number
  targetDate: string | null
  url: string
  createdAt: string
  updatedAt: string
  startedAt: string | null
  completedAt: string | null
  archivedAt: string | null
  owner: LinearReference | null
  leadTeam: LinearReference | null
}

export interface LinearInitiativeDetail extends LinearInitiative {
  content: string | null
  projects: LinearReference[]
}

export interface LinearInitiativeLink {
  id: string
  initiative: LinearReference & { status: string }
}

export interface LinearStatusUpdate {
  id: string
  body: string
  health: string
  url: string
  createdAt: string
  updatedAt: string
  user: LinearReference
}

export interface LinearIssueHistoryEntry {
  id: string
  createdAt: string
  actor: LinearReference | null
  fromState: LinearStateReference | null
  toState: LinearStateReference | null
  fromAssignee: LinearReference | null
  toAssignee: LinearReference | null
  fromProject: LinearReference | null
  toProject: LinearReference | null
  fromCycle: LinearCycleReference | null
  toCycle: LinearCycleReference | null
  fromPriority: number | null
  toPriority: number | null
  fromEstimate: number | null
  toEstimate: number | null
  fromDueDate: string | null
  toDueDate: string | null
  fromTitle: string | null
  toTitle: string | null
  addedLabelIds: string[] | null
  removedLabelIds: string[] | null
  updatedDescription: boolean | null
  archived: boolean | null
}

export interface LinearThreadComment {
  id: string
  body: string
  url: string
  parentId: string | null
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
  user: LinearUserReference | null
  resolvingUser: LinearUserReference | null
  issue: { id: string; title: string } | null
}

export interface LinearReaction {
  id: string
  emoji: string
  createdAt: string
  user: LinearReference | null
}

export interface LinearLinkedAttachment {
  id: string
  title: string
  subtitle: string | null
  url: string
  sourceType: string | null
  createdAt: string
  updatedAt: string
  issue: LinearIssueReference
}

export interface LinearProjectSummary {
  id: string
  name: string
  description: string
  status: LinearStateReference
  priority: number
  health: string | null
  progress: number
  startDate: string | null
  targetDate: string | null
  url: string
  lead: LinearReference | null
}

export interface LinearUserDetail extends LinearUser {
  guest: boolean
  title: string | null
  timezone: string | null
  url: string
}

export interface LinearTeamDetail extends LinearTeam {
  visibility: string
  timezone: string
  cyclesEnabled: boolean
  triageEnabled: boolean
  issueEstimationType: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  parent: LinearReference | null
  activeCycle: LinearCycleReference | null
  defaultIssueState: LinearStateReference | null
}

export interface LinearWorkspace {
  id: string
  name: string
  urlKey: string
  logoUrl: string | null
  userCount: number
  createdIssueCount: number
  createdAt: string
}

export interface LinearCustomerRecord {
  id: string
  name: string
  domains: string[]
  externalIds: string[]
  logoUrl: string | null
  slugId: string
  approximateNeedCount: number
  revenue: number | null
  size: number | null
  url: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
}

export interface LinearCustomView {
  id: string
  name: string
  description: string | null
  modelName: string
  shared: boolean
  slugId: string
  createdAt: string
  updatedAt: string
  owner: LinearReference
  team: LinearReference | null
}

export interface LinearTemplate {
  id: string
  name: string
  description: string | null
  type: string
  createdAt: string
  updatedAt: string
  team: LinearReference | null
}

export interface LinearRelease {
  id: string
  name: string
  version: string | null
  description: string | null
  url: string
  commitSha: string | null
  startDate: string | null
  targetDate: string | null
  startedAt: string | null
  completedAt: string | null
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  stage: LinearStateReference
  pipeline: LinearReference
}

export interface LinearReleaseDetail extends LinearRelease {
  issueCount: number
  issues: Array<LinearIssueReference & { url: string; state: LinearStateReference }>
}

export interface LinearReleasePipeline {
  id: string
  name: string
  slugId: string
  type: string
  isProduction: boolean
  url: string
  createdAt: string
  updatedAt: string
  stages: Array<LinearStateReference & { position: number }>
}

/** One issue in a batch create; the batch's team applies when it names none. */
export type LinearBatchIssue = Omit<LinearCreateIssueParams, 'teamId' | 'accessToken'> & {
  teamId?: string
}

export interface LinearListDocumentsParams {
  teamId?: string
  projectId?: string
  nameFilter?: string
  includeArchived?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListDocumentsResponse extends ToolResponse {
  output: { documents: LinearDocument[]; pageInfo: LinearPageInfo }
}

export interface LinearGetDocumentParams {
  documentId: string
  accessToken?: string
}

export interface LinearGetDocumentResponse extends ToolResponse {
  output: { document: LinearDocument }
}

export interface LinearCreateDocumentParams {
  title: string
  content?: string
  projectId?: string
  teamId?: string
  issueId?: string
  releaseId?: string
  parentDocumentId?: string
  icon?: string
  accessToken?: string
}

export interface LinearCreateDocumentResponse extends ToolResponse {
  output: { document: LinearDocument }
}

export interface LinearUpdateDocumentParams {
  documentId: string
  title?: string
  content?: string
  icon?: string
  moveToProjectId?: string
  accessToken?: string
}

export interface LinearUpdateDocumentResponse extends ToolResponse {
  output: { document: LinearDocument }
}

export interface LinearDeleteDocumentParams {
  documentId: string
  accessToken?: string
}

export interface LinearDeleteDocumentResponse extends ToolResponse {
  output: { success: boolean; documentId: string }
}

export interface LinearSearchDocumentsParams {
  query: string
  teamId?: string
  includeArchived?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearSearchDocumentsResponse extends ToolResponse {
  output: { documents: LinearDocument[]; pageInfo: LinearPageInfo }
}

export interface LinearListInitiativesParams {
  status?: string
  nameFilter?: string
  includeArchived?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListInitiativesResponse extends ToolResponse {
  output: { initiatives: LinearInitiative[]; pageInfo: LinearPageInfo }
}

export interface LinearGetInitiativeParams {
  initiativeId: string
  accessToken?: string
}

export interface LinearGetInitiativeResponse extends ToolResponse {
  output: { initiative: LinearInitiativeDetail }
}

export interface LinearCreateInitiativeParams {
  name: string
  description?: string
  content?: string
  status?: string
  ownerId?: string
  priority?: number
  targetDate?: string
  accessToken?: string
}

export interface LinearCreateInitiativeResponse extends ToolResponse {
  output: { initiative: LinearInitiative }
}

export interface LinearUpdateInitiativeParams {
  initiativeId: string
  name?: string
  description?: string
  content?: string
  status?: string
  ownerId?: string
  priority?: number
  targetDate?: string
  accessToken?: string
}

export interface LinearUpdateInitiativeResponse extends ToolResponse {
  output: { initiative: LinearInitiative }
}

export interface LinearArchiveInitiativeParams {
  initiativeId: string
  accessToken?: string
}

export interface LinearArchiveInitiativeResponse extends ToolResponse {
  output: { success: boolean; initiativeId: string }
}

export interface LinearListProjectInitiativesParams {
  projectId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListProjectInitiativesResponse extends ToolResponse {
  output: { initiativeLinks: LinearInitiativeLink[]; pageInfo: LinearPageInfo }
}

export interface LinearAddProjectToInitiativeParams {
  initiativeId: string
  projectId: string
  accessToken?: string
}

export interface LinearAddProjectToInitiativeResponse extends ToolResponse {
  output: { initiativeLink: LinearInitiativeLink }
}

export interface LinearRemoveProjectFromInitiativeParams {
  initiativeLinkId: string
  accessToken?: string
}

export interface LinearRemoveProjectFromInitiativeResponse extends ToolResponse {
  output: { success: boolean; initiativeLinkId: string }
}

export interface LinearCreateInitiativeUpdateParams {
  initiativeId: string
  body: string
  health?: string
  accessToken?: string
}

export interface LinearCreateInitiativeUpdateResponse extends ToolResponse {
  output: { update: LinearStatusUpdate }
}

export interface LinearListInitiativeUpdatesParams {
  initiativeId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListInitiativeUpdatesResponse extends ToolResponse {
  output: { updates: LinearStatusUpdate[]; pageInfo: LinearPageInfo }
}

export interface LinearBatchCreateIssuesParams {
  issues: LinearBatchIssue[] | string
  teamId?: string
  accessToken?: string
}

export interface LinearBatchCreateIssuesResponse extends ToolResponse {
  output: { issues: LinearIssueRecord[] }
}

export interface LinearBatchUpdateIssuesParams extends LinearIssueUpdateFields {
  issueIds: string[]
  accessToken?: string
}

export interface LinearBatchUpdateIssuesResponse extends ToolResponse {
  output: { issues: LinearIssueRecord[] }
}

export interface LinearFindIssueByBranchParams {
  branchName: string
  accessToken?: string
}

export interface LinearFindIssueByBranchResponse extends ToolResponse {
  output: { issue: LinearIssueRecord }
}

export interface LinearSubscribeToIssueParams {
  issueId: string
  subscriberId?: string
  accessToken?: string
}

export interface LinearSubscribeToIssueResponse extends ToolResponse {
  output: { success: boolean; issueId: string }
}

export interface LinearUnsubscribeFromIssueParams {
  issueId: string
  subscriberId?: string
  accessToken?: string
}

export interface LinearUnsubscribeFromIssueResponse extends ToolResponse {
  output: { success: boolean; issueId: string }
}

export interface LinearListIssueHistoryParams {
  issueId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListIssueHistoryResponse extends ToolResponse {
  output: { history: LinearIssueHistoryEntry[]; pageInfo: LinearPageInfo }
}

export interface LinearResolveCommentParams {
  commentId: string
  resolvingCommentId?: string
  accessToken?: string
}

export interface LinearResolveCommentResponse extends ToolResponse {
  output: { comment: LinearThreadComment }
}

export interface LinearUnresolveCommentParams {
  commentId: string
  accessToken?: string
}

export interface LinearUnresolveCommentResponse extends ToolResponse {
  output: { comment: LinearThreadComment }
}

export interface LinearCreateReactionParams {
  emoji: string
  issueId?: string
  commentId?: string
  projectUpdateId?: string
  initiativeUpdateId?: string
  accessToken?: string
}

export interface LinearCreateReactionResponse extends ToolResponse {
  output: { reaction: LinearReaction }
}

export interface LinearDeleteReactionParams {
  reactionId: string
  accessToken?: string
}

export interface LinearDeleteReactionResponse extends ToolResponse {
  output: { success: boolean; reactionId: string }
}

export interface LinearFindAttachmentsByUrlParams {
  url: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearFindAttachmentsByUrlResponse extends ToolResponse {
  output: { attachments: LinearLinkedAttachment[]; pageInfo: LinearPageInfo }
}

export interface LinearLinkUrlParams {
  issueId: string
  url: string
  title?: string
  accessToken?: string
}

export interface LinearLinkUrlResponse extends ToolResponse {
  output: { attachment: LinearLinkedAttachment }
}

export interface LinearLinkSlackMessageParams {
  issueId: string
  url: string
  title?: string
  syncToCommentThread?: boolean
  accessToken?: string
}

export interface LinearLinkSlackMessageResponse extends ToolResponse {
  output: { attachment: LinearLinkedAttachment }
}

export interface LinearUpdateCycleParams {
  cycleId: string
  name?: string
  description?: string
  startsAt?: string
  endsAt?: string
  accessToken?: string
}

export interface LinearUpdateCycleResponse extends ToolResponse {
  output: { cycle: (LinearCycle & { description: string | null }) | null }
}

export interface LinearSearchProjectsParams {
  query: string
  teamId?: string
  includeArchived?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearSearchProjectsResponse extends ToolResponse {
  output: { projects: LinearProjectSummary[]; pageInfo: LinearPageInfo }
}

export interface LinearUnarchiveProjectParams {
  projectId: string
  accessToken?: string
}

export interface LinearUnarchiveProjectResponse extends ToolResponse {
  output: { success: boolean; projectId: string }
}

export interface LinearUpdateProjectUpdateParams {
  projectUpdateId: string
  body?: string
  health?: string
  accessToken?: string
}

export interface LinearUpdateProjectUpdateResponse extends ToolResponse {
  output: { update: LinearStatusUpdate }
}

export interface LinearGetUserParams {
  userId: string
  accessToken?: string
}

export interface LinearGetUserResponse extends ToolResponse {
  output: { user: LinearUserDetail }
}

export interface LinearGetTeamParams {
  teamId: string
  accessToken?: string
}

export interface LinearGetTeamResponse extends ToolResponse {
  output: { team: LinearTeamDetail }
}

export interface LinearListTeamMembersParams {
  teamId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListTeamMembersResponse extends ToolResponse {
  output: { users: LinearUserDetail[]; pageInfo: LinearPageInfo }
}

export interface LinearGetWorkspaceParams {
  accessToken?: string
}

export interface LinearGetWorkspaceResponse extends ToolResponse {
  output: { workspace: LinearWorkspace }
}

export interface LinearDeleteCustomerRequestParams {
  customerNeedId: string
  keepAttachment?: boolean
  accessToken?: string
}

export interface LinearDeleteCustomerRequestResponse extends ToolResponse {
  output: { success: boolean; customerNeedId: string }
}

export interface LinearUpsertCustomerParams {
  externalId?: string
  domains?: string[]
  name?: string
  logoUrl?: string
  ownerId?: string
  revenue?: number
  size?: number
  statusId?: string
  tierId?: string
  accessToken?: string
}

export interface LinearUpsertCustomerResponse extends ToolResponse {
  output: { customer: LinearCustomerRecord }
}

export interface LinearDeleteFavoriteParams {
  favoriteId: string
  accessToken?: string
}

export interface LinearDeleteFavoriteResponse extends ToolResponse {
  output: { success: boolean; favoriteId: string }
}

export interface LinearRestoreLabelParams {
  labelId: string
  accessToken?: string
}

export interface LinearRestoreLabelResponse extends ToolResponse {
  output: { success: boolean; labelId: string }
}

export interface LinearListCustomViewsParams {
  nameFilter?: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListCustomViewsResponse extends ToolResponse {
  output: { customViews: LinearCustomView[]; pageInfo: LinearPageInfo }
}

export interface LinearListCustomViewIssuesParams {
  customViewId: string
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListCustomViewIssuesResponse extends ToolResponse {
  output: { issues: LinearIssueRecord[]; pageInfo: LinearPageInfo }
}

export interface LinearListTemplatesParams {
  templateType?: string
  teamId?: string
  first?: number
  accessToken?: string
}

export interface LinearListTemplatesResponse extends ToolResponse {
  output: { templates: LinearTemplate[] }
}

export interface LinearListReleasesParams {
  pipelineId?: string
  stageType?: string
  nameFilter?: string
  includeArchived?: boolean
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListReleasesResponse extends ToolResponse {
  output: { releases: LinearRelease[]; pageInfo: LinearPageInfo }
}

export interface LinearGetReleaseParams {
  releaseId: string
  accessToken?: string
}

export interface LinearGetReleaseResponse extends ToolResponse {
  output: { release: LinearReleaseDetail }
}

export interface LinearCreateReleaseParams {
  pipelineId: string
  name: string
  version?: string
  description?: string
  commitSha?: string
  stageId?: string
  startDate?: string
  targetDate?: string
  accessToken?: string
}

export interface LinearCreateReleaseResponse extends ToolResponse {
  output: { release: LinearRelease }
}

export interface LinearUpdateReleaseParams {
  releaseId: string
  name?: string
  version?: string
  description?: string
  commitSha?: string
  stageId?: string
  startDate?: string
  targetDate?: string
  accessToken?: string
}

export interface LinearUpdateReleaseResponse extends ToolResponse {
  output: { release: LinearRelease }
}

export interface LinearListReleasePipelinesParams {
  first?: number
  after?: string
  accessToken?: string
}

export interface LinearListReleasePipelinesResponse extends ToolResponse {
  output: { releasePipelines: LinearReleasePipeline[]; pageInfo: LinearPageInfo }
}
