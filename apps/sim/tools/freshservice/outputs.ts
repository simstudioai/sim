import type { OutputProperty } from '@/tools/types'

/**
 * Output fields of problems, changes, releases, assets, people, knowledge and lifecycle requests,
 * named as `mapFreshservice` reads them from Freshservice's snake_case records.
 */

const NUMBER_LIST = { type: 'number' } as const
const STRING_LIST = { type: 'string' } as const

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
  customFields: { type: 'json', description: 'Custom field values by field name', optional: true },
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
  roles: { type: 'json', description: 'Roles (role_id, assignment_scope, groups)' },
  lastActiveAt: {
    type: 'string',
    description: 'When they were last active',
    optional: true,
    nullable: true,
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
