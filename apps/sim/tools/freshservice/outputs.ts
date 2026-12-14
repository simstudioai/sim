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
  resolutionNotes: { type: 'string', description: 'Resolution note', optional: true },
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
  status: { type: 'number', description: '1 open, 2 in progress, 3 completed' },
  agentId: { type: 'number', description: 'User ID of the assigned agent', nullable: true },
  groupId: { type: 'number', description: 'ID of the assigned group', nullable: true },
  dueDate: { type: 'string', description: 'When it is due', nullable: true },
  notifyBefore: { type: 'number', description: 'Seconds before the due date to send a reminder' },
  workspaceId: { type: 'number', description: 'Workspace ID', optional: true },
  closedAt: { type: 'string', description: 'When it was completed', nullable: true },
  createdAt: { type: 'string', description: 'When it was created' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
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
