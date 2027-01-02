import type { OutputProperty } from '@/tools/types'

const ATTACHMENTS_OUTPUT = {
  type: 'array',
  description: 'Attached files',
  optional: true,
  items: {
    type: 'object',
    properties: {
      id: { type: 'number', description: 'Attachment ID, for Download Attachment' },
      name: { type: 'string', description: 'File name' },
      content_type: { type: 'string', description: 'MIME type' },
      size: { type: 'number', description: 'Size in bytes' },
      attachment_url: { type: 'string', description: 'Link to the file' },
      created_at: { type: 'string', description: 'When the file was attached' },
    },
  },
} as const satisfies OutputProperty

const STRING_LIST = { type: 'string' } as const

export const FRESHSERVICE_TICKET_PROPERTIES = {
  id: { type: 'number', description: 'Ticket ID' },
  subject: { type: 'string', description: 'Subject' },
  description: { type: 'string', description: 'Description as HTML', optional: true },
  descriptionText: { type: 'string', description: 'Description as plain text', optional: true },
  type: { type: 'string', description: 'Incident, Service Request or Major Incident' },
  status: {
    type: 'number',
    description: '2 open, 3 pending, 4 resolved, 5 closed, or a custom status',
  },
  priority: { type: 'number', description: '1 low, 2 medium, 3 high, 4 urgent' },
  urgency: { type: 'number', description: 'Urgency', optional: true },
  impact: { type: 'number', description: 'Impact', optional: true },
  source: { type: 'number', description: 'Channel the ticket came from' },
  requesterId: { type: 'number', description: 'User ID of the requester' },
  requestedForId: {
    type: 'number',
    description: 'User ID of the person it was raised for',
    optional: true,
  },
  responderId: { type: 'number', description: 'User ID of the assigned agent', nullable: true },
  groupId: { type: 'number', description: 'ID of the assigned group', nullable: true },
  departmentId: { type: 'number', description: 'Department ID', nullable: true },
  category: { type: 'string', description: 'Category', nullable: true },
  subCategory: { type: 'string', description: 'Sub-category', nullable: true },
  itemCategory: { type: 'string', description: 'Item category', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  dueBy: { type: 'string', description: 'When the ticket is due', nullable: true },
  frDueBy: { type: 'string', description: 'When the first response is due', nullable: true },
  isEscalated: { type: 'boolean', description: 'Whether the ticket was escalated' },
  frEscalated: { type: 'boolean', description: 'Whether the first response was late' },
  spam: { type: 'boolean', description: 'Whether the ticket is marked as spam' },
  deleted: { type: 'boolean', description: 'Whether the ticket is in the trash', optional: true },
  ccEmails: { type: 'array', description: 'Copied email addresses', items: STRING_LIST },
  toEmails: { type: 'array', description: 'Addresses the ticket was sent to', items: STRING_LIST },
  tags: { type: 'array', description: 'Tags', items: STRING_LIST, optional: true },
  customFields: { type: 'json', description: 'Custom field values by field name' },
  attachments: ATTACHMENTS_OUTPUT,
  approvalStatusName: {
    type: 'string',
    description: 'Approval status of a service request',
    optional: true,
  },
  resolutionNotes: {
    type: 'string',
    description: 'Resolution note',
    optional: true,
    nullable: true,
  },
  createdAt: { type: 'string', description: 'When the ticket was created' },
  updatedAt: { type: 'string', description: 'When the ticket was last updated' },
  requester: { type: 'json', description: 'Requester, when included', optional: true },
  requestedFor: {
    type: 'json',
    description: 'Person it was raised for, when included',
    optional: true,
  },
  stats: {
    type: 'json',
    description: 'Response and resolution times, when included',
    optional: true,
  },
  department: { type: 'json', description: 'Department, when included', optional: true },
  conversations: {
    type: 'json',
    description: 'First ten conversations, when included',
    optional: true,
  },
  relatedTickets: {
    type: 'json',
    description: 'Parent or child tickets, when included',
    optional: true,
  },
  assets: { type: 'json', description: 'Linked assets, when included', optional: true },
  impactedServices: {
    type: 'json',
    description: 'Impacted services, when included',
    optional: true,
  },
  problem: { type: 'json', description: 'Linked problem, when included', optional: true },
  change: { type: 'json', description: 'Linked change, when included', optional: true },
  changes: { type: 'json', description: 'Linked changes, when included', optional: true },
  feedback: { type: 'json', description: 'Survey response, when included', optional: true },
  onboardingContext: {
    type: 'json',
    description: 'Onboarding details, when included',
    optional: true,
  },
  offboardingContext: {
    type: 'json',
    description: 'Offboarding details, when included',
    optional: true,
  },
  createdBy: { type: 'json', description: 'Who created the ticket, when included', optional: true },
  skill: { type: 'json', description: 'Assigned skill, when included', optional: true },
  skillset: { type: 'json', description: 'Skillset, when included', optional: true },
  journeyRequests: {
    type: 'json',
    description: 'Linked journey requests, when included',
    optional: true,
  },
  journeyData: {
    type: 'json',
    description: 'Journey form data, when included',
    optional: true,
  },
  fwdEmails: {
    type: 'array',
    description: 'Addresses the ticket was forwarded to',
    items: STRING_LIST,
    optional: true,
  },
  replyCcEmails: {
    type: 'array',
    description: 'Addresses copied on replies',
    items: STRING_LIST,
    optional: true,
  },
  emailConfigId: {
    type: 'number',
    description: 'ID of the support email the ticket uses',
    optional: true,
    nullable: true,
  },
  slaPolicyId: { type: 'number', description: 'SLA policy ID', optional: true, nullable: true },
  resolutionNotesHtml: {
    type: 'string',
    description: 'Resolution note as HTML',
    optional: true,
    nullable: true,
  },
  createdWithinBusinessHours: {
    type: 'boolean',
    description: 'Whether it was raised within business hours',
    optional: true,
  },
  approvalStatus: {
    type: 'json',
    description: 'Approval status code of a service request',
    optional: true,
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_TICKET_FIELD_PROPERTIES = {
  id: { type: 'number', description: 'Field ID' },
  name: { type: 'string', description: 'Field name to use in customFields and queries' },
  label: { type: 'string', description: 'Label agents see' },
  description: { type: 'string', description: 'Description', nullable: true },
  fieldType: { type: 'string', description: 'Field type' },
  workspaceId: { type: 'number', description: 'Workspace ID, or null when global', nullable: true },
  defaultField: { type: 'boolean', description: 'False for a custom field' },
  requiredForAgents: { type: 'boolean', description: 'Whether agents must fill it' },
  requiredForClosure: { type: 'boolean', description: 'Whether it must be filled to close' },
  choices: { type: 'json', description: 'Allowed values' },
  nestedFields: { type: 'json', description: 'Dependent fields' },
} as const satisfies Record<string, OutputProperty>

/** Problem, change and release fields mark a mandatory field `required`, not per role. */
export const FRESHSERVICE_RECORD_FIELD_PROPERTIES = {
  id: { type: 'number', description: 'Field ID' },
  name: { type: 'string', description: 'Field name to use in customFields' },
  label: { type: 'string', description: 'Label agents see' },
  description: { type: 'string', description: 'Description', nullable: true },
  fieldType: { type: 'string', description: 'Field type' },
  workspaceId: { type: 'number', description: 'Workspace ID, or null when global', nullable: true },
  defaultField: { type: 'boolean', description: 'False for a custom field' },
  required: { type: 'boolean', description: 'Whether the field must be filled' },
  requiredForClosure: { type: 'boolean', description: 'Whether it must be filled to close' },
  choices: { type: 'json', description: 'Allowed values' },
  nestedFields: { type: 'json', description: 'Dependent fields' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_ACTIVITY_PROPERTIES = {
  actor: {
    type: 'object',
    description: 'Who acted',
    properties: {
      id: { type: 'number', description: 'User ID, or 0 for a workflow' },
      name: { type: 'string', description: 'Name' },
    },
  },
  content: { type: 'string', description: 'What happened' },
  subContents: { type: 'array', description: 'Further details', items: STRING_LIST },
  createdAt: { type: 'string', description: 'When it happened' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_CONVERSATION_PROPERTIES = {
  id: { type: 'number', description: 'Conversation ID' },
  ticketId: { type: 'number', description: 'Ticket ID' },
  userId: { type: 'number', description: 'User ID of the author' },
  body: { type: 'string', description: 'Content as HTML' },
  bodyText: { type: 'string', description: 'Content as plain text' },
  incoming: { type: 'boolean', description: 'Whether it came from the requester', optional: true },
  private: { type: 'boolean', description: 'Whether only agents can see it', optional: true },
  source: {
    type: 'number',
    description: '0 email, 1 form, 2 note, 3 status, 4 meta, 5 feedback, 6 forwarded email',
    optional: true,
  },
  fromEmail: { type: 'string', description: 'Sender address', optional: true, nullable: true },
  toEmails: { type: 'array', description: 'Recipient addresses', items: STRING_LIST },
  ccEmails: { type: 'array', description: 'Copied addresses', items: STRING_LIST, optional: true },
  bccEmails: {
    type: 'array',
    description: 'Blind-copied addresses',
    items: STRING_LIST,
    optional: true,
  },
  attachments: ATTACHMENTS_OUTPUT,
  createdAt: { type: 'string', description: 'When it was added' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_TASK_PROPERTIES = {
  id: { type: 'number', description: 'Task ID' },
  title: { type: 'string', description: 'Title' },
  description: { type: 'string', description: 'Description', nullable: true },
  status: { type: 'number', description: '1 open, 2 in progress, 3 completed, 4 blocked' },
  agentId: { type: 'number', description: 'User ID of the assigned agent', nullable: true },
  groupId: { type: 'number', description: 'ID of the assigned group', nullable: true },
  dueDate: { type: 'string', description: 'When it is due', nullable: true },
  notifyBefore: { type: 'number', description: 'Seconds before the due date to send a reminder' },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  closedAt: { type: 'string', description: 'When it was completed', nullable: true },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_TIME_ENTRY_PROPERTIES = {
  id: { type: 'number', description: 'Time entry ID' },
  agentId: { type: 'number', description: 'User ID of the agent the time belongs to' },
  timeSpent: { type: 'string', description: 'Time spent as hours and minutes, such as 03:00' },
  billable: { type: 'boolean', description: 'Whether the time is billable' },
  timerRunning: { type: 'boolean', description: 'Whether a timer is running' },
  note: { type: 'string', description: 'What the time was spent on', nullable: true },
  executedAt: { type: 'string', description: 'When the work was done', nullable: true },
  startTime: {
    type: 'string',
    description: 'When the time entry or timer started',
    nullable: true,
  },
  taskId: { type: 'number', description: 'ID of the linked task', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true, nullable: true },
  customFields: { type: 'json', description: 'Custom field values', optional: true },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it last changed' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_SERVICE_ITEM_PROPERTIES = {
  id: { type: 'number', description: 'Internal ID' },
  displayId: { type: 'number', description: 'Item ID to use in other operations' },
  name: { type: 'string', description: 'Name' },
  shortDescription: { type: 'string', description: 'Short description', optional: true },
  description: { type: 'string', description: 'Description', optional: true },
  categoryId: { type: 'number', description: 'Category ID', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  visibility: { type: 'number', description: '1 draft, 2 published' },
  itemType: { type: 'number', description: '1 normal, 2 loaner' },
  deliveryTime: { type: 'number', description: 'Estimated delivery hours', nullable: true },
  cost: { type: 'string', description: 'Cost', optional: true, nullable: true },
  allowQuantity: { type: 'boolean', description: 'Whether more than one can be requested' },
  isBundle: { type: 'boolean', description: 'Whether it contains child items' },
  deleted: { type: 'boolean', description: 'Whether it is deleted' },
  customFields: {
    type: 'json',
    description: 'Fields of the request form',
    optional: true,
  },
  childItems: { type: 'json', description: 'Items in the bundle', optional: true },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_SERVICE_CATEGORY_PROPERTIES = {
  id: { type: 'number', description: 'Category ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  position: { type: 'number', description: 'Position in the catalog' },
  parentId: { type: 'number', description: 'Parent category ID', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
} as const satisfies Record<string, OutputProperty>

/** The list endpoint gives a stage number and a service item ID; the write endpoints give objects. */
export const FRESHSERVICE_REQUESTED_ITEM_PROPERTIES = {
  id: { type: 'number', description: 'Requested item ID' },
  createdAt: { type: 'string', description: 'When it was added, when listed', optional: true },
  updatedAt: { type: 'string', description: 'When it last changed, when listed', optional: true },
  quantity: { type: 'number', description: 'Quantity' },
  stage: {
    type: 'json',
    description:
      'Stage: 1 requested, 2 delivered, 3 cancelled, 4 fulfilled, 5 partially fulfilled. A number when listed, an object with id and name after a change',
  },
  serviceItemId: { type: 'number', description: 'Service item ID, when listed', optional: true },
  itemId: { type: 'number', description: 'Service item ID, after a change', optional: true },
  item: { type: 'json', description: 'Service item, after a change', optional: true },
  loaned: { type: 'boolean', description: 'Whether it is a loaner', optional: true },
  costPerRequest: { type: 'number', description: 'Cost, when listed', optional: true },
  deliveryTime: {
    type: 'number',
    description: 'Estimated delivery time in hours, when listed',
    optional: true,
    nullable: true,
  },
  serviceRequestId: {
    type: 'number',
    description: 'ID of the service request, after a change',
    optional: true,
  },
  isParent: { type: 'boolean', description: 'Whether it is the main item', optional: true },
  remarks: { type: 'string', description: 'Remarks', optional: true, nullable: true },
  customFields: { type: 'json', description: 'Request form values', optional: true },
  attachments: ATTACHMENTS_OUTPUT,
} as const satisfies Record<string, OutputProperty>

const ID_AND_NAME = {
  id: { type: 'number', description: 'ID' },
  name: { type: 'string', description: 'Name' },
} as const

export const FRESHSERVICE_APPROVAL_PROPERTIES = {
  id: { type: 'number', description: 'Approval ID' },
  parent: { type: 'string', description: 'ticket or change', optional: true },
  parentId: { type: 'number', description: 'ID of the ticket or change', optional: true },
  approverId: { type: 'number', description: 'User ID of the approver' },
  approverName: { type: 'string', description: 'Name of the approver' },
  approvalStatus: {
    type: 'object',
    description: '0 requested, 1 approved, 2 rejected, 3 cancelled',
    properties: ID_AND_NAME,
  },
  approvalType: {
    type: 'number',
    description: 'Who must approve: 1 everyone, 2 anyone, 3 majority, 4 first responder',
    optional: true,
  },
  approvalGroup: {
    type: 'object',
    description: 'Approval group',
    optional: true,
    properties: ID_AND_NAME,
  },
  level: { type: 'number', description: 'Approval level', optional: true },
  delegatee: {
    type: 'object',
    description: 'Person approving on their behalf',
    optional: true,
    properties: ID_AND_NAME,
  },
  latestRemark: { type: 'string', description: 'Latest remark', optional: true, nullable: true },
  userId: { type: 'number', description: 'User ID of the person who asked' },
  userName: { type: 'string', description: 'Name of the person who asked' },
  createdAt: { type: 'string', description: 'When it was requested' },
  updatedAt: { type: 'string', description: 'When it last changed' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_APPROVAL_GROUP_PROPERTIES = {
  id: { type: 'number', description: 'Approval group ID' },
  name: { type: 'string', description: 'Name' },
  approvalStatus: {
    type: 'object',
    description: '0 requested, 1 approved, 2 rejected, 3 cancelled',
    properties: ID_AND_NAME,
  },
  approvalType: {
    type: 'number',
    description: 'Who must approve: 1 everyone, 2 anyone, 3 majority, 4 first responder',
  },
  level: { type: 'number', description: 'Approval level' },
  approvals: { type: 'json', description: 'Approvals in the group', optional: true },
} as const satisfies Record<string, OutputProperty>

const NUMBER_LIST = { type: 'number' } as const

const ITIL_RECORD = {
  id: { type: 'number', description: 'ID' },
  subject: { type: 'string', description: 'Subject' },
  description: {
    type: 'string',
    description: 'Description as HTML',
    optional: true,
    nullable: true,
  },
  descriptionText: {
    type: 'string',
    description: 'Description as plain text',
    optional: true,
    nullable: true,
  },
  priority: { type: 'number', description: '1 low, 2 medium, 3 high, 4 urgent' },
  agentId: { type: 'number', description: 'User ID of the assigned agent', nullable: true },
  groupId: { type: 'number', description: 'ID of the assigned group', nullable: true },
  departmentId: { type: 'number', description: 'Department ID', nullable: true },
  category: { type: 'string', description: 'Category', nullable: true },
  subCategory: { type: 'string', description: 'Sub-category', nullable: true },
  itemCategory: { type: 'string', description: 'Item category', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  customFields: { type: 'json', description: 'Custom field values by field name', optional: true },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_PROBLEM_PROPERTIES = {
  ...ITIL_RECORD,
  requesterId: { type: 'number', description: 'User ID of the person who raised it' },
  status: { type: 'number', description: '1 open, 2 change requested, 3 closed' },
  impact: { type: 'number', description: '1 low, 2 medium, 3 high' },
  dueBy: { type: 'string', description: 'When it is due', nullable: true },
  knownError: { type: 'boolean', description: 'Whether it is a known error' },
  associatedChange: {
    type: 'number',
    description: 'ID of the linked change',
    optional: true,
    nullable: true,
  },
  analysisFields: { type: 'json', description: 'Cause, symptom and impact', optional: true },
  assets: { type: 'json', description: 'Linked assets', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_CHANGE_PROPERTIES = {
  ...ITIL_RECORD,
  requesterId: { type: 'number', description: 'User ID of the person who raised it' },
  status: {
    type: 'number',
    description: '1 open, 2 planning, 3 approval, 4 pending release, 5 pending review, 6 closed',
  },
  impact: { type: 'number', description: '1 low, 2 medium, 3 high' },
  risk: { type: 'number', description: '1 low, 2 medium, 3 high, 4 very high' },
  changeType: { type: 'number', description: '1 minor, 2 standard, 3 major, 4 emergency' },
  approvalStatus: { type: 'number', description: 'Approval status', nullable: true },
  plannedStartDate: { type: 'string', description: 'Planned start', nullable: true },
  plannedEndDate: { type: 'string', description: 'Planned end', nullable: true },
  maintenanceWindow: { type: 'json', description: 'Linked maintenance window', optional: true },
  blackoutWindow: { type: 'json', description: 'Overlapping blackout window', optional: true },
  assets: { type: 'json', description: 'Linked assets', optional: true },
  impactedServices: { type: 'json', description: 'Impacted services', optional: true },
  planningFields: { type: 'json', description: 'Planning fields', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_RELEASE_PROPERTIES = {
  ...ITIL_RECORD,
  status: {
    type: 'number',
    description: '1 open, 2 on hold, 3 in progress, 4 incomplete, 5 completed',
  },
  releaseType: { type: 'number', description: '1 minor, 2 standard, 3 major, 4 emergency' },
  plannedStartDate: { type: 'string', description: 'Planned start', nullable: true },
  plannedEndDate: { type: 'string', description: 'Planned end', nullable: true },
  workStartDate: { type: 'string', description: 'When work started', nullable: true },
  workEndDate: { type: 'string', description: 'When work ended', nullable: true },
  associatedAssets: {
    type: 'array',
    description: 'IDs of linked assets',
    items: NUMBER_LIST,
    optional: true,
  },
  associatedChanges: {
    type: 'array',
    description: 'IDs of linked changes',
    items: NUMBER_LIST,
    optional: true,
  },
  planningFields: { type: 'json', description: 'Build and test plans', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_NOTE_PROPERTIES = {
  id: { type: 'number', description: 'Note ID' },
  body: { type: 'string', description: 'Content as HTML' },
  bodyText: { type: 'string', description: 'Content as plain text' },
  userId: { type: 'number', description: 'User ID of the author' },
  notifyEmails: { type: 'array', description: 'Addresses notified', items: STRING_LIST },
  private: {
    type: 'boolean',
    description: 'Whether only agents can see it (changes only)',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When it was added' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_ASSET_PROPERTIES = {
  id: { type: 'number', description: 'Internal ID' },
  displayId: { type: 'number', description: 'Asset ID to use in other operations' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  assetTypeId: { type: 'number', description: 'Asset type ID' },
  assetTag: { type: 'string', description: 'Asset tag', nullable: true },
  impact: { type: 'string', description: 'low, medium or high' },
  usageType: { type: 'string', description: 'permanent or loaner' },
  authorType: { type: 'string', description: 'Whether a user or a discovery tool created it' },
  userId: { type: 'number', description: 'User ID of the person using it', nullable: true },
  agentId: { type: 'number', description: 'User ID of the agent managing it', nullable: true },
  groupId: {
    type: 'number',
    description: 'ID of the group managing it',
    optional: true,
    nullable: true,
  },
  departmentId: { type: 'number', description: 'Department ID', nullable: true },
  locationId: { type: 'number', description: 'Location ID', nullable: true },
  assignedOn: { type: 'string', description: 'When it was assigned', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  typeFields: {
    type: 'json',
    description: 'Fields of its asset type, when included',
    optional: true,
  },
  sources: {
    type: 'array',
    description: 'Where its data came from',
    items: STRING_LIST,
    optional: true,
  },
  endOfLife: { type: 'string', description: 'End-of-life date', optional: true, nullable: true },
  discoveryEnabled: {
    type: 'boolean',
    description: 'Whether discovery tools can update it',
    optional: true,
  },
  createdBySource: {
    type: 'string',
    description: 'Source that created it, such as User or Discovery Agent',
    optional: true,
    nullable: true,
  },
  lastUpdatedBySource: {
    type: 'string',
    description: 'Source that last changed it',
    optional: true,
    nullable: true,
  },
  createdByUser: {
    type: 'number',
    description: 'User ID of who created it',
    optional: true,
    nullable: true,
  },
  lastUpdatedByUser: {
    type: 'number',
    description: 'User ID of who last changed it',
    optional: true,
    nullable: true,
  },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_ASSET_TYPE_PROPERTIES = {
  id: { type: 'number', description: 'Asset type ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  parentAssetTypeId: { type: 'number', description: 'Parent asset type ID', nullable: true },
  visible: { type: 'boolean', description: 'Whether it is shown' },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_ASSET_FIELD_SECTION_PROPERTIES = {
  fieldHeader: { type: 'string', description: 'Section name' },
  fields: {
    type: 'json',
    description: 'Fields in the section (name, label, field_type, data_type, required, choices)',
  },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_ASSET_REQUEST_PROPERTIES = {
  id: { type: 'number', description: 'Link ID' },
  requestType: { type: 'string', description: 'Ticket, Problem, Change or another type' },
  requestId: { type: 'string', description: 'Display ID of the request, such as INC-61' },
  requestDetails: { type: 'string', description: 'Subject of the request' },
  requestStatus: { type: 'string', description: 'Status of the request' },
  createdAt: { type: 'string', description: 'When it was linked' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_RELATIONSHIP_PROPERTIES = {
  id: { type: 'number', description: 'Relationship ID' },
  relationshipTypeId: { type: 'number', description: 'Relationship type ID' },
  primaryId: { type: 'number', description: 'ID of the first item' },
  primaryType: { type: 'string', description: 'asset, requester, agent, department or software' },
  secondaryId: { type: 'number', description: 'ID of the second item' },
  secondaryType: { type: 'string', description: 'asset, requester, agent, department or software' },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_RELATIONSHIP_TYPE_PROPERTIES = {
  id: { type: 'number', description: 'Relationship type ID' },
  isDefault: { type: 'boolean', description: 'Whether it is built in' },
  description: { type: 'string', description: 'Description', nullable: true },
  downstreamRelation: { type: 'string', description: 'Name read from the first item' },
  upstreamRelation: { type: 'string', description: 'Name read from the second item' },
  downstreamImpact: { type: 'boolean', description: 'Whether impact flows downstream' },
  upstreamImpact: { type: 'boolean', description: 'Whether impact flows upstream' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_REQUESTER_PROPERTIES = {
  id: { type: 'number', description: 'User ID' },
  firstName: { type: 'string', description: 'First name' },
  lastName: { type: 'string', description: 'Last name', nullable: true },
  jobTitle: { type: 'string', description: 'Job title', nullable: true },
  primaryEmail: { type: 'string', description: 'Email address', nullable: true },
  secondaryEmails: { type: 'array', description: 'Other email addresses', items: STRING_LIST },
  workPhoneNumber: { type: 'string', description: 'Work phone number', nullable: true },
  mobilePhoneNumber: { type: 'string', description: 'Mobile phone number', nullable: true },
  departmentIds: { type: 'array', description: 'Department IDs', items: NUMBER_LIST },
  reportingManagerId: { type: 'number', description: 'User ID of their manager', nullable: true },
  locationId: { type: 'number', description: 'Location ID', nullable: true },
  timeZone: { type: 'string', description: 'Time zone', nullable: true },
  language: { type: 'string', description: 'Language code', nullable: true },
  active: { type: 'boolean', description: 'Whether the account is active' },
  isAgent: { type: 'boolean', description: 'Whether they are also an agent', optional: true },
  hasLoggedIn: { type: 'boolean', description: 'Whether they have ever signed in', optional: true },
  customFields: { type: 'json', description: 'Custom field values by field name', optional: true },
  address: { type: 'string', description: 'Address', optional: true, nullable: true },
  timeFormat: { type: 'string', description: '12h or 24h', optional: true, nullable: true },
  backgroundInformation: {
    type: 'string',
    description: 'Background information',
    optional: true,
    nullable: true,
  },
  vipUser: { type: 'boolean', description: 'Whether they are a VIP', optional: true },
  externalId: {
    type: 'string',
    description: 'Their ID in another system',
    optional: true,
    nullable: true,
  },
  departmentNames: {
    type: 'array',
    description: 'Department names',
    items: STRING_LIST,
    optional: true,
  },
  locationName: { type: 'string', description: 'Location name', optional: true, nullable: true },
  canSeeAllTicketsFromAssociatedDepartments: {
    type: 'boolean',
    description: 'Whether they can see tickets raised by others in their departments',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When they were created', optional: true },
  updatedAt: { type: 'string', description: 'When they were last updated', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_AGENT_PROPERTIES = {
  id: { type: 'number', description: 'User ID' },
  firstName: { type: 'string', description: 'First name' },
  lastName: { type: 'string', description: 'Last name', nullable: true },
  email: { type: 'string', description: 'Email address' },
  jobTitle: { type: 'string', description: 'Job title', nullable: true },
  occasional: { type: 'boolean', description: 'Whether they are an occasional agent' },
  active: { type: 'boolean', description: 'Whether the account is active' },
  departmentIds: { type: 'array', description: 'Department IDs', items: NUMBER_LIST },
  locationId: { type: 'number', description: 'Location ID', nullable: true },
  memberOf: { type: 'array', description: 'IDs of groups they belong to', items: NUMBER_LIST },
  observerOf: { type: 'array', description: 'IDs of groups they observe', items: NUMBER_LIST },
  roles: {
    type: 'json',
    description: 'Roles (role_id, assignment_scope, groups)',
    optional: true,
    nullable: true,
  },
  workPhoneNumber: {
    type: 'string',
    description: 'Work phone number',
    optional: true,
    nullable: true,
  },
  mobilePhoneNumber: {
    type: 'string',
    description: 'Mobile phone number',
    optional: true,
    nullable: true,
  },
  reportingManagerId: {
    type: 'number',
    description: 'User ID of their manager',
    optional: true,
    nullable: true,
  },
  customFields: { type: 'json', description: 'Custom field values by field name', optional: true },
  hasLoggedIn: { type: 'boolean', description: 'Whether they have ever signed in', optional: true },
  lastLoginAt: {
    type: 'string',
    description: 'When they last signed in',
    optional: true,
    nullable: true,
  },
  lastActiveAt: {
    type: 'string',
    description: 'When they were last active',
    optional: true,
    nullable: true,
  },
  address: { type: 'string', description: 'Address', optional: true, nullable: true },
  timeFormat: { type: 'string', description: '12h or 24h', optional: true, nullable: true },
  backgroundInformation: {
    type: 'string',
    description: 'Background information',
    optional: true,
    nullable: true,
  },
  vipUser: { type: 'boolean', description: 'Whether they are a VIP', optional: true },
  externalId: {
    type: 'string',
    description: 'Their ID in another system',
    optional: true,
    nullable: true,
  },
  departmentNames: {
    type: 'array',
    description: 'Department names',
    items: STRING_LIST,
    optional: true,
  },
  locationName: { type: 'string', description: 'Location name', optional: true, nullable: true },
  canSeeAllTicketsFromAssociatedDepartments: {
    type: 'boolean',
    description: 'Whether they can see tickets raised by others in their departments',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When they were created', optional: true },
  updatedAt: { type: 'string', description: 'When they were last updated', optional: true },
  timeZone: { type: 'string', description: 'Time zone', optional: true, nullable: true },
  language: { type: 'string', description: 'Language code', optional: true, nullable: true },
  signature: {
    type: 'string',
    description: 'Email signature as HTML',
    optional: true,
    nullable: true,
  },
  memberOfPendingApproval: {
    type: 'array',
    description: 'IDs of restricted groups whose membership awaits approval',
    items: NUMBER_LIST,
    optional: true,
  },
  observerOfPendingApproval: {
    type: 'array',
    description: 'IDs of restricted groups whose observer access awaits approval',
    items: NUMBER_LIST,
    optional: true,
  },
  workspaceIds: {
    type: 'array',
    description: 'IDs of the workspaces they are added to',
    items: NUMBER_LIST,
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_GROUP_PROPERTIES = {
  id: { type: 'number', description: 'Group ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  members: { type: 'array', description: 'User IDs of members', items: NUMBER_LIST },
  observers: { type: 'array', description: 'User IDs of observers', items: NUMBER_LIST },
  leaders: {
    type: 'array',
    description: 'User IDs of leaders',
    items: NUMBER_LIST,
    optional: true,
  },
  restricted: { type: 'boolean', description: 'Whether the group is restricted' },
  escalateTo: {
    type: 'number',
    description: 'User ID escalated to when unassigned',
    nullable: true,
  },
  unassignedFor: { type: 'string', description: 'How long before escalation', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_REQUESTER_GROUP_PROPERTIES = {
  id: { type: 'number', description: 'Requester group ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  type: { type: 'string', description: 'manual or rule_based' },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_MEMBER_PROPERTIES = {
  id: { type: 'number', description: 'User ID' },
  firstName: { type: 'string', description: 'First name' },
  lastName: { type: 'string', description: 'Last name', nullable: true },
  email: { type: 'string', description: 'Email address', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_DEPARTMENT_PROPERTIES = {
  id: { type: 'number', description: 'Department ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  headUserId: {
    type: 'number',
    description: 'User ID of the head',
    optional: true,
    nullable: true,
  },
  primeUserId: {
    type: 'number',
    description: 'User ID of the prime user',
    optional: true,
    nullable: true,
  },
  domains: { type: 'array', description: 'Email domains', items: STRING_LIST, optional: true },
  customFields: { type: 'json', description: 'Custom field values by field name', optional: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_LOCATION_PROPERTIES = {
  id: { type: 'number', description: 'Location ID' },
  name: { type: 'string', description: 'Name' },
  parentLocationId: { type: 'number', description: 'Parent location ID', nullable: true },
  primaryContactId: { type: 'number', description: 'User ID of the main contact', nullable: true },
  address: {
    type: 'json',
    description: 'Address (line1, line2, city, state, country, zipcode)',
  },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_WORKSPACE_PROPERTIES = {
  id: { type: 'number', description: 'Workspace ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  primary: { type: 'boolean', description: 'Whether it is the primary workspace' },
  restricted: { type: 'boolean', description: 'Whether it is restricted' },
  state: { type: 'string', description: 'active or inactive' },
  templateName: { type: 'string', description: 'Template, such as it or hr' },
  type: { type: 'string', description: 'workspace or client' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_ARTICLE_PROPERTIES = {
  id: { type: 'number', description: 'Article ID' },
  title: { type: 'string', description: 'Title' },
  description: { type: 'string', description: 'Content as HTML' },
  descriptionText: { type: 'string', description: 'Content as plain text' },
  status: { type: 'number', description: '1 draft, 2 published' },
  articleType: { type: 'number', description: '1 permanent, 2 workaround' },
  approvalStatus: {
    type: 'number',
    description: '0 requested, 1 approved, 2 rejected',
    nullable: true,
  },
  folderId: { type: 'number', description: 'Folder ID' },
  categoryId: { type: 'number', description: 'Category ID' },
  tags: { type: 'array', description: 'Tags', items: STRING_LIST, optional: true },
  keywords: { type: 'array', description: 'Keywords', items: STRING_LIST },
  url: {
    type: 'string',
    description: 'External link, for an article that points elsewhere',
    nullable: true,
  },
  views: { type: 'number', description: 'Number of views' },
  thumbsUp: { type: 'number', description: 'Upvotes' },
  thumbsDown: { type: 'number', description: 'Downvotes' },
  reviewDate: { type: 'string', description: 'When to review it next', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  createdAt: { type: 'string', description: 'When it was written' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_SOLUTION_CATEGORY_PROPERTIES = {
  id: { type: 'number', description: 'Category ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  position: { type: 'number', description: 'Position' },
  defaultCategory: { type: 'boolean', description: 'Whether it is the default category' },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_SOLUTION_FOLDER_PROPERTIES = {
  id: { type: 'number', description: 'Folder ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  categoryId: { type: 'number', description: 'Category ID' },
  position: { type: 'number', description: 'Position' },
  visibility: { type: 'number', description: 'Who can see it' },
  defaultFolder: { type: 'boolean', description: 'Whether it is the default folder' },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_LIFECYCLE_FIELD_PROPERTIES = {
  name: { type: 'string', description: 'Field name to use in Create Lifecycle Request' },
  label: { type: 'string', description: 'Label' },
  fieldType: { type: 'string', description: 'Field type' },
  required: { type: 'boolean', description: 'Whether it must be filled' },
  placeholder: { type: 'string', description: 'Placeholder', nullable: true },
  position: { type: 'number', description: 'Position on the form' },
  dataSource: {
    type: 'number',
    description:
      'For lookups: 1 locations, 2 requesters, 3 agents, 4 assets, 5 all users, 6 departments',
    optional: true,
  },
  choices: { type: 'json', description: 'Allowed values', optional: true },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_LIFECYCLE_REQUEST_PROPERTIES = {
  id: { type: 'number', description: 'Request ID' },
  subject: { type: 'string', description: 'Subject' },
  status: {
    type: 'number',
    description: '1 awaiting information, 2 cancelled, 3 in progress',
  },
  ticketId: {
    type: 'number',
    description: 'ID of its ticket, once raised',
    optional: true,
    nullable: true,
  },
  fields: { type: 'json', description: 'Form values by field name' },
  actors: { type: 'json', description: 'People who must respond, by role', optional: true },
  lookupValues: { type: 'json', description: 'Details of looked-up records', optional: true },
  createdAt: { type: 'string', description: 'When it was raised' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_LIFECYCLE_TICKET_PROPERTIES = {
  id: { type: 'number', description: 'Ticket ID' },
  subject: { type: 'string', description: 'Subject' },
  status: { type: 'number', description: '2 open, 3 pending, 4 resolved, 5 closed' },
  responderEmail: { type: 'string', description: 'Email of the assigned agent', nullable: true },
  predecessorTicketId: {
    type: 'number',
    description: 'Ticket that must finish first',
    nullable: true,
  },
  successorTicketIds: { type: 'array', description: 'Tickets that follow', items: NUMBER_LIST },
  createdAt: { type: 'string', description: 'When it was raised' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_ROLE_PROPERTIES = {
  id: { type: 'number', description: 'Role ID, for the roles of Create or Update Agent' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  default: { type: 'boolean', description: 'Whether it is a built-in role' },
  roleType: {
    type: 'number',
    description: '1 admin role, 2 agent role',
    optional: true,
  },
  scopes: {
    type: 'json',
    description: 'Access by record type, such as {"ticket": "Global Access"}',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the role was created' },
  updatedAt: { type: 'string', description: 'When the role was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_CSAT_RESPONSE_PROPERTIES = {
  id: { type: 'number', description: 'Survey response ID' },
  overallRating: { type: 'number', description: 'Code of the overall rating' },
  overallRatingText: { type: 'string', description: 'Overall rating, such as Awesome' },
  primaryQuestion: { type: 'string', description: 'Main survey question' },
  questionnaireResponses: {
    type: 'json',
    description: 'Answered questions, each with question.question_text and answers[].answer_text',
  },
  createdAt: { type: 'string', description: 'When the response was given' },
  updatedAt: { type: 'string', description: 'When the response was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_CANNED_RESPONSE_FOLDER_PROPERTIES = {
  id: { type: 'number', description: 'Folder ID' },
  name: { type: 'string', description: 'Name' },
  type: { type: 'string', description: 'Folder type, such as Personal or Custom' },
  responsesCount: { type: 'number', description: 'Number of canned responses in it' },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  createdAt: { type: 'string', description: 'When the folder was created' },
  updatedAt: { type: 'string', description: 'When the folder was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_CANNED_RESPONSE_PROPERTIES = {
  id: { type: 'number', description: 'Canned response ID' },
  title: { type: 'string', description: 'Title' },
  folderId: { type: 'number', description: 'ID of its folder' },
  content: { type: 'string', description: 'Content as plain text' },
  contentHtml: { type: 'string', description: 'Content as HTML, ready to send in a reply' },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  attachments: ATTACHMENTS_OUTPUT,
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_CUSTOM_OBJECT_PROPERTIES = {
  id: { type: 'number', description: 'Custom object ID' },
  title: { type: 'string', description: 'Title' },
  description: { type: 'string', description: 'Description', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  updatedAt: { type: 'string', description: 'When it was last updated', optional: true },
  lastUpdatedBy: {
    type: 'json',
    description: 'Who last updated it (id, name, email)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const FRESHSERVICE_CUSTOM_OBJECT_DETAIL_PROPERTIES = {
  id: { type: 'number', description: 'Custom object ID' },
  name: { type: 'string', description: 'Internal name' },
  title: { type: 'string', description: 'Title' },
  description: { type: 'string', description: 'Description', nullable: true },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  fields: {
    type: 'json',
    description:
      'Fields (name, label, type, required, choices, meta); use the names as keys of recordData',
  },
  meta: { type: 'json', description: 'Totals, such as total_records_count', optional: true },
} as const satisfies Record<string, OutputProperty>
