import { requireParams } from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const requireFreshserviceParams = requireParams

export const FRESHSERVICE_WORKSPACE_PARAM = {
  type: 'number',
  required: false,
  visibility: 'user-or-llm',
  description: 'Workspace ID; the primary workspace when omitted',
} as const satisfies ToolConfig['params'][string]

/** Fields of tickets that Create and Update share, as Update takes them. */
export const FRESHSERVICE_TICKET_PARAMS = {
  subject: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Ticket subject',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Description; HTML is allowed',
  },
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Requester's email address",
  },
  requesterId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of an existing requester, instead of an email',
  },
  phone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Requester's phone number",
  },
  requesterName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Requester's name",
  },
  status: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Status: 2 open, 3 pending, 4 resolved, 5 closed, or a custom status number',
  },
  priority: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Priority: 1 low, 2 medium, 3 high, 4 urgent',
  },
  urgency: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Urgency number',
  },
  impact: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Impact number',
  },
  source: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Channel number, such as 1 email, 2 portal, 3 phone, 4 chat',
  },
  category: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Category',
  },
  subCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Sub-category',
  },
  itemCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Item category',
  },
  groupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the group to assign',
  },
  responderId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the agent to assign',
  },
  departmentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Department ID',
  },
  dueBy: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When the ticket is due (ISO 8601)',
  },
  firstResponseDueBy: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When the first response is due (ISO 8601)',
  },
  ccEmails: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated email addresses to copy',
  },
  tags: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated tags, replacing every tag on the ticket',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name, from List Ticket Fields',
  },
} as const satisfies ToolConfig['params']

/** Fields of problems that Create and Update share, as Update takes them. */
export const FRESHSERVICE_PROBLEM_PARAMS = {
  subject: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Subject',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Description; HTML is allowed',
  },
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email of the person raising it',
  },
  requesterId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the person raising it, instead of an email',
  },
  priority: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 low, 2 medium, 3 high, 4 urgent',
  },
  status: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 open, 2 change requested, 3 closed',
  },
  impact: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 low, 2 medium, 3 high',
  },
  dueBy: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When it is due (ISO 8601); two days after creation when omitted on create',
  },
  knownError: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether it is a known error',
  },
  agentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the agent to assign',
  },
  groupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the group to assign',
  },
  departmentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Department ID',
  },
  category: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Category',
  },
  subCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Sub-category',
  },
  itemCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Item category',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name, from List Record Fields',
  },
  analysisFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Cause, symptom and impact, as {"problem_cause": {"description": "..."}, ...}',
  },
} as const satisfies ToolConfig['params']

/** Fields of changes that Create and Update share, as Update takes them. */
export const FRESHSERVICE_CHANGE_PARAMS = {
  subject: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Subject',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Description; HTML is allowed',
  },
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email of the person raising it',
  },
  requesterId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the person raising it, instead of an email',
  },
  priority: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 low, 2 medium, 3 high, 4 urgent',
  },
  status: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description:
      '1 open, 2 planning, 3 awaiting approval, 4 pending release, 5 pending review, 6 closed. On create, only the first status of the lifecycle (the default)',
  },
  impact: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 low, 2 medium, 3 high',
  },
  risk: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 low, 2 medium, 3 high, 4 very high',
  },
  changeType: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 minor, 2 standard, 3 major, 4 emergency',
  },
  plannedStartDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Planned start (ISO 8601)',
  },
  plannedEndDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Planned end (ISO 8601)',
  },
  agentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the agent to assign',
  },
  groupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the group to assign',
  },
  departmentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Department ID',
  },
  category: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Category',
  },
  subCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Sub-category',
  },
  itemCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Item category',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name, from List Record Fields',
  },
} as const satisfies ToolConfig['params']

/** Fields of releases that Create and Update share, as Update takes them. */
export const FRESHSERVICE_RELEASE_PARAMS = {
  subject: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Subject',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Description; HTML is allowed',
  },
  priority: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 low, 2 medium, 3 high, 4 urgent',
  },
  status: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 open, 2 on hold, 3 in progress, 4 incomplete, 5 completed',
  },
  releaseType: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 minor, 2 standard, 3 major, 4 emergency',
  },
  plannedStartDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Planned start (ISO 8601)',
  },
  plannedEndDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Planned end (ISO 8601)',
  },
  workStartDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When work started (ISO 8601)',
  },
  workEndDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When work ended (ISO 8601)',
  },
  agentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the agent to assign',
  },
  groupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the group to assign',
  },
  departmentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Department ID',
  },
  category: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Category',
  },
  subCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Sub-category',
  },
  itemCategory: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Item category',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name, from List Record Fields',
  },
} as const satisfies ToolConfig['params']

/** Fields of requesters that Create and Update share, as Update takes them. */
export const FRESHSERVICE_REQUESTER_PARAMS = {
  firstName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'First name',
  },
  lastName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Last name',
  },
  jobTitle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Job title',
  },
  primaryEmail: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email address',
  },
  secondaryEmails: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated other email addresses',
  },
  workPhone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Work phone number',
  },
  mobilePhone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Mobile phone number',
  },
  departmentIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated department IDs',
  },
  reportingManagerId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of their manager',
  },
  locationId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Location ID',
  },
  timeZone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Time zone, such as Eastern Time (US & Canada)',
  },
  language: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Language code, such as en',
  },
  address: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Address',
  },
  timeFormat: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'How they see times: 12h or 24h',
  },
  backgroundInformation: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Background information',
  },
  vipUser: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether they are a VIP',
  },
  externalId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Their ID in an identity provider such as Okta; unique across users',
  },
  canSeeDepartmentTickets: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Whether they can see tickets raised by other members of their departments; needs a department',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name',
  },
} as const satisfies ToolConfig['params']

/** Fields of agents that Create and Update share, as Update takes them. */
export const FRESHSERVICE_AGENT_PARAMS = {
  firstName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'First name',
  },
  lastName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Last name',
  },
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email address; no other agent or requester can have it',
  },
  occasional: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description:
      'True for an occasional agent, false for a full-time agent, who uses a full-time license (default false)',
  },
  jobTitle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Job title',
  },
  workPhone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Work phone number',
  },
  mobilePhone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Mobile phone number',
  },
  departmentIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated department IDs. Replaces the current list on update',
  },
  canSeeDepartmentTickets: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Whether the agent can see tickets raised by other members of their departments; needs a department',
  },
  reportingManagerId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of their manager',
  },
  locationId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Location ID',
  },
  timeZone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Time zone, such as Eastern Time (US & Canada); needs a plan with time zones',
  },
  timeFormat: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'How the agent sees times: 12h or 24h',
  },
  language: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Language code, such as en; needs a plan with languages',
  },
  address: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Address',
  },
  backgroundInformation: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Background information about the agent',
  },
  signature: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email signature as HTML',
  },
  externalId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Their ID in another system, such as an HR system; unique across users',
  },
  memberOf: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated IDs of the groups the agent is a member of. Replaces the current list on update',
  },
  observerOf: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated IDs of the groups the agent observes. Replaces the current list on update',
  },
  roles: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'JSON array of roles, such as [{"role_id": 7, "assignment_scope": "specified_groups", "groups": [4]}]. assignment_scope is entire_helpdesk, member_groups, specified_groups or assigned_items; groups only with specified_groups. Replaces all roles on update',
  },
  workspaceIds: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated IDs of the workspaces to add the agent to. Replaces the current list on update',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom agent field values by field name',
  },
} as const satisfies ToolConfig['params']

/** Fields of assets that Create and Update share, as Update takes them. */
export const FRESHSERVICE_ASSET_PARAMS = {
  name: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Asset name',
  },
  assetTypeId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Asset type ID, from List Asset Types',
  },
  assetTag: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Asset tag',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Description',
  },
  impact: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'low, medium or high',
  },
  usageType: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'permanent or loaner',
  },
  userId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the person using it; not with userEmail',
  },
  userEmail: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email of an existing user using it, instead of userId',
  },
  agentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the agent managing it',
  },
  groupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the group managing it',
  },
  departmentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Department ID',
  },
  locationId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Location ID',
  },
  assignedOn: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When it was assigned (ISO 8601)',
  },
  typeFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Fields of its asset type, such as {"serial_number_25": "SN1"}, from List Asset Type Fields',
  },
  endOfLife: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'End-of-life date only, such as 2030-01-31; a time is refused',
  },
} as const satisfies ToolConfig['params']

/** Fields of articles that Create and Update share, as Update takes them. */
export const FRESHSERVICE_ARTICLE_PARAMS = {
  title: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Title',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Content as HTML',
  },
  folderId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Folder ID',
  },
  status: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 draft, 2 published',
  },
  articleType: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 permanent, 2 workaround',
  },
  tags: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated tags',
  },
  keywords: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated keywords',
  },
  reviewDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'When to review it next, in ISO 8601 such as 2027-06-30T00:00:00Z; not in the past',
  },
} as const satisfies ToolConfig['params']

/** Fields of time entries that Create and Update share, as Update takes them. */
export const FRESHSERVICE_TIME_ENTRY_PARAMS = {
  agentId: {
    type: 'number',
    required: true,
    visibility: 'user-or-llm',
    description: 'User ID of the agent the time belongs to',
  },
  timeSpent: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Time spent as hours and minutes, such as 01:30; required unless timerRunning is true, and not allowed with it',
  },
  timerRunning: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description:
      'True to start a timer, false to stop it. An agent can run only one timer at a time',
  },
  note: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'What the time was spent on',
  },
  billable: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the time is billable',
  },
  executedAt: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When the work was done, in ISO 8601, no later than now',
  },
  taskId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of a task on the ticket assigned to the same agent',
  },
} as const satisfies ToolConfig['params']

/** Fields of tasks that Create and Update share, as Update takes them. */
export const FRESHSERVICE_TASK_PARAMS = {
  title: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Task title',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Task description',
  },
  status: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: '1 open, 2 in progress, 3 completed, 4 blocked',
  },
  dueDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When it is due (ISO 8601)',
  },
  notifyBefore: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Seconds before the due date to send a reminder: 0, 900, 1800, 2700, 3600 or 7200',
  },
  agentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the agent to assign',
  },
  groupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the group to assign',
  },
} as const satisfies ToolConfig['params']

/** Ticket fields for Create Ticket and Create Child Ticket. */
export const FRESHSERVICE_NEW_TICKET_PARAMS = {
  ...requireFreshserviceParams(FRESHSERVICE_TICKET_PARAMS, ['subject', 'description']),
  email: {
    ...FRESHSERVICE_TICKET_PARAMS.email,
    description: "Requester's email address; a new requester is created when none has it",
  },
  phone: {
    ...FRESHSERVICE_TICKET_PARAMS.phone,
    description: "Requester's phone number, when there is no email",
  },
  requesterName: {
    ...FRESHSERVICE_TICKET_PARAMS.requesterName,
    description: "Requester's name; required when only a phone number is given",
  },
  status: {
    ...FRESHSERVICE_TICKET_PARAMS.status,
    description:
      'Status: 2 open, 3 pending, 4 resolved, 5 closed, or a custom status number (default 2)',
  },
  priority: {
    ...FRESHSERVICE_TICKET_PARAMS.priority,
    description: 'Priority: 1 low, 2 medium, 3 high, 4 urgent (default 1)',
  },
  tags: { ...FRESHSERVICE_TICKET_PARAMS.tags, description: 'Comma-separated tags' },
  workspaceId: FRESHSERVICE_WORKSPACE_PARAM,
} satisfies ToolConfig['params']
