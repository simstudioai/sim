import type { OutputProperty } from '@/tools/types'

const STRING_LIST = { type: 'string' } as const
const NUMBER_LIST = { type: 'number' } as const

const ATTACHMENTS_OUTPUT = {
  type: 'array',
  description: 'Attached files',
  optional: true,
  items: {
    type: 'object',
    properties: {
      id: { type: 'number', description: 'Attachment ID' },
      name: { type: 'string', description: 'File name' },
      contentType: { type: 'string', description: 'MIME type' },
      size: { type: 'number', description: 'Size in bytes', optional: true },
      fileSize: { type: 'number', description: 'Size in bytes', optional: true },
      attachmentUrl: { type: 'string', description: 'Link to the file' },
      createdAt: { type: 'string', description: 'When the file was attached' },
      updatedAt: { type: 'string', description: 'When the file was last updated' },
    },
  },
} as const satisfies OutputProperty

export const FRESHDESK_TICKET_PROPERTIES = {
  id: { type: 'number', description: 'Ticket ID' },
  subject: { type: 'string', description: 'Subject', nullable: true },
  description: {
    type: 'string',
    description: 'Description as HTML; on lists only with include=description',
    optional: true,
  },
  descriptionText: {
    type: 'string',
    description: 'Description as plain text; on lists only with include=description',
    optional: true,
  },
  status: { type: 'number', description: '2 open, 3 pending, 4 resolved, 5 closed, or custom' },
  priority: { type: 'number', description: '1 low, 2 medium, 3 high, 4 urgent' },
  source: {
    type: 'number',
    description:
      'Channel: 1 email, 2 portal, 3 phone, 7 chat, 9 feedback widget, 10 outbound email',
  },
  type: { type: 'string', description: 'Ticket type', nullable: true },
  requesterId: { type: 'number', description: 'Contact ID of the requester' },
  responderId: { type: 'number', description: 'ID of the assigned agent', nullable: true },
  groupId: { type: 'number', description: 'ID of the assigned group', nullable: true },
  companyId: { type: 'number', description: 'Company ID', nullable: true, optional: true },
  productId: { type: 'number', description: 'Product ID', nullable: true },
  emailConfigId: { type: 'number', description: 'Email config ID', nullable: true },
  ccEmails: { type: 'array', description: 'Copied email addresses', items: STRING_LIST },
  fwdEmails: {
    type: 'array',
    description: 'Addresses the ticket was forwarded to',
    items: STRING_LIST,
  },
  replyCcEmails: { type: 'array', description: 'Addresses copied on replies', items: STRING_LIST },
  toEmails: {
    type: 'array',
    description: 'Addresses the ticket was sent to',
    items: STRING_LIST,
    nullable: true,
  },
  tags: { type: 'array', description: 'Tags', items: STRING_LIST, optional: true },
  customFields: {
    type: 'json',
    description: 'Custom field values by field name',
    optional: true,
  },
  dueBy: { type: 'string', description: 'When the ticket is due', nullable: true },
  frDueBy: { type: 'string', description: 'When the first response is due', nullable: true },
  isEscalated: { type: 'boolean', description: 'Whether the ticket was escalated' },
  frEscalated: { type: 'boolean', description: 'Whether the first response was late' },
  spam: { type: 'boolean', description: 'Whether the ticket is marked as spam' },
  deleted: { type: 'boolean', description: 'Whether the ticket is in the trash', optional: true },
  associationType: {
    type: 'number',
    description: '1 parent, 2 child, 3 tracker, 4 related',
    nullable: true,
    optional: true,
  },
  associatedTicketsList: {
    type: 'array',
    description: 'IDs of linked tickets: children of a parent, or the parent of a child',
    items: NUMBER_LIST,
    optional: true,
  },
  attachments: ATTACHMENTS_OUTPUT,
  stats: {
    type: 'json',
    description: 'closed_at, resolved_at and first_responded_at; only with include=stats',
    optional: true,
  },
  requester: {
    type: 'json',
    description: 'Requester id, name, email, mobile and phone; only with include=requester',
    optional: true,
  },
  company: {
    type: 'json',
    description: 'Company id and name; only with include=company',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the ticket was created' },
  updatedAt: { type: 'string', description: 'When the ticket was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_CONVERSATION_PROPERTIES = {
  id: { type: 'number', description: 'Conversation ID' },
  ticketId: { type: 'number', description: 'Ticket ID' },
  body: { type: 'string', description: 'Content as HTML' },
  bodyText: { type: 'string', description: 'Content as plain text' },
  userId: { type: 'number', description: 'ID of the agent or contact who added it' },
  incoming: {
    type: 'boolean',
    description: 'Whether it appears as created from outside',
    optional: true,
  },
  private: { type: 'boolean', description: 'Whether it is a private note', optional: true },
  source: {
    type: 'number',
    description:
      '0 reply, 2 note, 5 tweet, 6 survey feedback, 7 Facebook, 8 forwarded email, 9 phone, 11 e-commerce',
    optional: true,
  },
  supportEmail: {
    type: 'string',
    description: 'Support address a reply was sent from; null for notes',
    nullable: true,
    optional: true,
  },
  fromEmail: { type: 'string', description: 'Sender address', nullable: true, optional: true },
  toEmails: {
    type: 'array',
    description: 'Recipient addresses',
    items: STRING_LIST,
    optional: true,
  },
  ccEmails: { type: 'array', description: 'Copied addresses', items: STRING_LIST, optional: true },
  bccEmails: {
    type: 'array',
    description: 'Blind-copied addresses',
    items: STRING_LIST,
    optional: true,
  },
  repliedTo: {
    type: 'array',
    description: 'Addresses a reply was sent to',
    items: STRING_LIST,
    optional: true,
  },
  notifiedTo: {
    type: 'array',
    description: 'Addresses notified about a note',
    items: STRING_LIST,
    optional: true,
  },
  attachments: ATTACHMENTS_OUTPUT,
  lastEditedAt: {
    type: 'string',
    description: 'When it was last edited',
    nullable: true,
    optional: true,
  },
  lastEditedUserId: {
    type: 'number',
    description: 'ID of the agent who last edited it',
    nullable: true,
    optional: true,
  },
  createdAt: { type: 'string', description: 'When it was added' },
  updatedAt: { type: 'string', description: 'When it was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_CONTACT_PROPERTIES = {
  id: { type: 'number', description: 'Contact ID' },
  name: { type: 'string', description: 'Name' },
  email: { type: 'string', description: 'Primary email address', nullable: true },
  phone: { type: 'string', description: 'Phone number', nullable: true },
  mobile: { type: 'string', description: 'Mobile number', nullable: true },
  twitterId: { type: 'string', description: 'Twitter handle', nullable: true },
  uniqueExternalId: {
    type: 'string',
    description: 'External ID',
    nullable: true,
    optional: true,
  },
  otherEmails: {
    type: 'array',
    description: 'Additional email addresses',
    items: STRING_LIST,
    optional: true,
  },
  companyId: { type: 'number', description: 'ID of the primary company', nullable: true },
  viewAllTickets: {
    type: 'boolean',
    description: "Whether the contact can see all of their company's tickets",
    optional: true,
  },
  otherCompanies: {
    type: 'json',
    description: 'Additional companies, each with company_id and view_all_tickets',
    optional: true,
  },
  active: { type: 'boolean', description: 'Whether the contact is verified' },
  address: { type: 'string', description: 'Address', nullable: true },
  description: { type: 'string', description: 'Description', nullable: true },
  jobTitle: { type: 'string', description: 'Job title', nullable: true },
  language: { type: 'string', description: 'Language code', nullable: true },
  timeZone: { type: 'string', description: 'Time zone', nullable: true },
  contactType: { type: 'string', description: 'contact or visitor', optional: true },
  tags: { type: 'array', description: 'Tags', items: STRING_LIST, optional: true },
  customFields: {
    type: 'json',
    description: 'Custom field values by field name',
    optional: true,
  },
  deleted: { type: 'boolean', description: 'Whether the contact is deleted', optional: true },
  createdAt: { type: 'string', description: 'When the contact was created' },
  updatedAt: { type: 'string', description: 'When the contact was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_COMPANY_PROPERTIES = {
  id: { type: 'number', description: 'Company ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  note: { type: 'string', description: 'Note', nullable: true },
  domains: {
    type: 'array',
    description: 'Email domains that link contacts to the company',
    items: STRING_LIST,
  },
  healthScore: { type: 'string', description: 'Health score', nullable: true, optional: true },
  accountTier: { type: 'string', description: 'Account tier', nullable: true, optional: true },
  renewalDate: { type: 'string', description: 'Renewal date', nullable: true, optional: true },
  industry: { type: 'string', description: 'Industry', nullable: true, optional: true },
  customFields: {
    type: 'json',
    description: 'Custom field values by field name',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the company was created' },
  updatedAt: { type: 'string', description: 'When the company was last updated' },
} as const satisfies Record<string, OutputProperty>

/** An `{id, name}` match from a name search. */
export const FRESHDESK_MATCH_PROPERTIES = {
  id: { type: 'number', description: 'ID' },
  name: { type: 'string', description: 'Name' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_AGENT_PROPERTIES = {
  id: { type: 'number', description: 'User ID of the agent' },
  occasional: { type: 'boolean', description: 'Whether the agent is occasional, not full-time' },
  available: {
    type: 'boolean',
    description: 'Whether the agent is taking new tickets',
    optional: true,
  },
  availableSince: {
    type: 'string',
    description: 'When the agent became available or unavailable',
    nullable: true,
    optional: true,
  },
  signature: { type: 'string', description: 'Signature as HTML', nullable: true },
  ticketScope: {
    type: 'number',
    description: '1 all tickets, 2 group tickets, 3 assigned tickets only',
  },
  type: {
    type: 'string',
    description: 'support_agent, field_agent or collaborator',
    optional: true,
  },
  groupIds: { type: 'array', description: 'Group IDs', items: NUMBER_LIST, optional: true },
  roleIds: { type: 'array', description: 'Role IDs', items: NUMBER_LIST, optional: true },
  skillIds: { type: 'array', description: 'Skill IDs', items: NUMBER_LIST, optional: true },
  focusMode: { type: 'boolean', description: 'Whether focus mode is on', optional: true },
  contact: {
    type: 'object',
    description: 'The agent as a person',
    properties: {
      name: { type: 'string', description: 'Name' },
      email: { type: 'string', description: 'Email address' },
      active: { type: 'boolean', description: 'Whether the agent is verified' },
      jobTitle: { type: 'string', description: 'Job title', nullable: true },
      language: { type: 'string', description: 'Language code', nullable: true },
      mobile: { type: 'string', description: 'Mobile number', nullable: true },
      phone: { type: 'string', description: 'Phone number', nullable: true },
      timeZone: { type: 'string', description: 'Time zone', nullable: true },
      lastLoginAt: { type: 'string', description: 'When the agent last signed in', nullable: true },
      createdAt: { type: 'string', description: 'When the person was created' },
      updatedAt: { type: 'string', description: 'When the person was last updated' },
    },
  },
  createdAt: { type: 'string', description: 'When the agent was created' },
  updatedAt: { type: 'string', description: 'When the agent was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_AGENT_MATCH_PROPERTIES = {
  id: { type: 'number', description: 'User ID of the agent' },
  name: { type: 'string', description: 'Name' },
  email: { type: 'string', description: 'Email address' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_GROUP_PROPERTIES = {
  id: { type: 'number', description: 'Group ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  businessHourId: { type: 'number', description: 'Business hours ID', nullable: true },
  escalateTo: {
    type: 'number',
    description: 'User ID emailed when a ticket stays unassigned',
    nullable: true,
  },
  unassignedFor: {
    type: 'string',
    description: 'How long before that email, such as 30m or 1h',
    nullable: true,
  },
  autoTicketAssign: {
    type: 'number',
    description:
      'Automatic assignment: 0 off, 1 round robin, 2 skill based, 3 load based, 12 omniroute',
    nullable: true,
  },
  agentIds: {
    type: 'array',
    description: 'User IDs of the agents in the group; only when reading one group',
    items: NUMBER_LIST,
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the group was created' },
  updatedAt: { type: 'string', description: 'When the group was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_TIME_ENTRY_PROPERTIES = {
  id: { type: 'number', description: 'Time entry ID' },
  ticketId: { type: 'number', description: 'Ticket ID' },
  agentId: { type: 'number', description: 'ID of the agent the time belongs to' },
  billable: { type: 'boolean', description: 'Whether the time is billable' },
  note: { type: 'string', description: 'Note', nullable: true },
  timeSpent: { type: 'string', description: 'Time spent as hh:mm' },
  timerRunning: { type: 'boolean', description: 'Whether the timer is running' },
  startTime: { type: 'string', description: 'When the timer last started', nullable: true },
  executedAt: { type: 'string', description: 'When the work was done', nullable: true },
  createdAt: { type: 'string', description: 'When the entry was created' },
  updatedAt: { type: 'string', description: 'When the entry was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_TICKET_FIELD_PROPERTIES = {
  id: { type: 'number', description: 'Field ID' },
  name: { type: 'string', description: 'Field name, as used in custom_fields and filter queries' },
  label: { type: 'string', description: 'Label agents see' },
  description: { type: 'string', description: 'Description', nullable: true },
  type: { type: 'string', description: 'Field type, such as default_status or custom_text' },
  position: { type: 'number', description: 'Position on the form' },
  default: { type: 'boolean', description: 'Whether it is a built-in field' },
  requiredForClosure: { type: 'boolean', description: 'Whether it is required to close' },
  requiredForAgents: { type: 'boolean', description: 'Whether agents must fill it in' },
  requiredForCustomers: { type: 'boolean', description: 'Whether customers must fill it in' },
  labelForCustomers: { type: 'string', description: 'Label customers see', nullable: true },
  customersCanEdit: { type: 'boolean', description: 'Whether customers can edit it' },
  displayedToCustomers: { type: 'boolean', description: 'Whether customers see it' },
  choices: { type: 'json', description: 'Allowed values', optional: true },
  nestedTicketFields: {
    type: 'json',
    description: 'Nested levels of a dependent field',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the field was created' },
  updatedAt: { type: 'string', description: 'When the field was last updated' },
} as const satisfies Record<string, OutputProperty>

/** A contact or company field, which share these attributes. */
export const FRESHDESK_CUSTOMER_FIELD_PROPERTIES = {
  id: { type: 'number', description: 'Field ID' },
  name: { type: 'string', description: 'Field name, as used in custom_fields and filter queries' },
  label: { type: 'string', description: 'Label agents see' },
  type: { type: 'string', description: 'Field type, such as default_email or custom_dropdown' },
  position: { type: 'number', description: 'Position on the form' },
  default: { type: 'boolean', description: 'Whether it is a built-in field' },
  requiredForAgents: { type: 'boolean', description: 'Whether agents must fill it in' },
  labelForCustomers: {
    type: 'string',
    description: 'Label customers see; contact fields only',
    optional: true,
  },
  choices: { type: 'json', description: 'Allowed values of a dropdown field', optional: true },
  createdAt: { type: 'string', description: 'When the field was created' },
  updatedAt: { type: 'string', description: 'When the field was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_CANNED_FOLDER_PROPERTIES = {
  id: { type: 'number', description: 'Folder ID' },
  name: { type: 'string', description: 'Name' },
  personal: { type: 'boolean', description: 'Whether only its owner can use it' },
  responsesCount: { type: 'number', description: 'Number of canned responses in it' },
  createdAt: { type: 'string', description: 'When the folder was created' },
  updatedAt: { type: 'string', description: 'When the folder was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_CANNED_RESPONSE_PROPERTIES = {
  id: { type: 'number', description: 'Canned response ID' },
  title: { type: 'string', description: 'Title' },
  folderId: { type: 'number', description: 'Folder ID' },
  content: { type: 'string', description: 'Content as plain text' },
  contentHtml: { type: 'string', description: 'Content as HTML' },
  attachments: ATTACHMENTS_OUTPUT,
  createdAt: { type: 'string', description: 'When the response was created' },
  updatedAt: { type: 'string', description: 'When the response was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_SOLUTION_CATEGORY_PROPERTIES = {
  id: { type: 'number', description: 'Category ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  visibleInPortals: {
    type: 'array',
    description: 'IDs of the portals that show it',
    items: NUMBER_LIST,
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the category was created' },
  updatedAt: { type: 'string', description: 'When the category was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_SOLUTION_FOLDER_PROPERTIES = {
  id: { type: 'number', description: 'Folder ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  visibility: {
    type: 'number',
    description:
      '1 all users, 2 logged-in users, 3 agents, 4 selected companies, 5 bots, 6 contact segments, 7 company segments',
  },
  parentFolderId: {
    type: 'number',
    description: 'ID of the parent folder',
    nullable: true,
    optional: true,
  },
  articlesCount: { type: 'number', description: 'Number of articles in it', optional: true },
  subFoldersCount: { type: 'number', description: 'Number of folders in it', optional: true },
  companyIds: {
    type: 'array',
    description: 'IDs of the companies that can see it',
    items: NUMBER_LIST,
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the folder was created' },
  updatedAt: { type: 'string', description: 'When the folder was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_ARTICLE_PROPERTIES = {
  id: { type: 'number', description: 'Article ID' },
  title: { type: 'string', description: 'Title' },
  description: { type: 'string', description: 'Content as HTML' },
  descriptionText: { type: 'string', description: 'Content as plain text', optional: true },
  status: { type: 'number', description: '1 draft, 2 published' },
  agentId: { type: 'number', description: 'ID of the agent who wrote it' },
  categoryId: { type: 'number', description: 'Category ID' },
  folderId: { type: 'number', description: 'Folder ID' },
  categoryName: { type: 'string', description: 'Category name', optional: true },
  folderName: { type: 'string', description: 'Folder name', optional: true },
  hits: { type: 'number', description: 'Number of views', optional: true },
  thumbsUp: { type: 'number', description: 'Number of up votes', optional: true },
  thumbsDown: { type: 'number', description: 'Number of down votes', optional: true },
  tags: { type: 'array', description: 'Tags', items: STRING_LIST, optional: true },
  seoData: {
    type: 'json',
    description: 'meta_title, meta_description and meta_keywords',
    optional: true,
  },
  createdAt: { type: 'string', description: 'When the article was created' },
  updatedAt: { type: 'string', description: 'When the article was last updated' },
} as const satisfies Record<string, OutputProperty>

export const FRESHDESK_PRODUCT_PROPERTIES = {
  id: { type: 'number', description: 'Product ID' },
  name: { type: 'string', description: 'Name' },
  description: { type: 'string', description: 'Description', nullable: true },
  createdAt: { type: 'string', description: 'When the product was created' },
  updatedAt: { type: 'string', description: 'When the product was last updated' },
} as const satisfies Record<string, OutputProperty>
