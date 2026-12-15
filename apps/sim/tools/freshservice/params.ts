import type { ToolConfig } from '@/tools/types'

/**
 * A copy of a shared field map with the named fields required, in the same order, for a Create
 * tool whose Update counterpart takes every field as optional.
 */
export function requireFreshserviceParams<T extends ToolConfig['params']>(
  params: T,
  names: readonly (keyof T & string)[]
): ToolConfig['params'] {
  return Object.fromEntries(
    Object.entries(params).map(([name, param]) => [
      name,
      names.some((required) => required === name) ? { ...param, required: true } : param,
    ])
  )
}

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
    description: 'When it is due (ISO 8601)',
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
    description: '1 open, 2 planning, 3 approval, 4 pending release, 5 pending review, 6 closed',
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
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name',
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
    description: 'User ID of the person using it',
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
    description: 'When to review it next (YYYY-MM-DD)',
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
    description: 'Time spent as hours and minutes, such as 01:30',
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
    description: '1 open, 2 in progress, 3 completed',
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
    description: 'Seconds before the due date to send a reminder',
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
  workspaceId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Workspace ID; the primary workspace when omitted',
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
