import type {
  FreshdeskArticleFields,
  FreshdeskCompanyFields,
  FreshdeskContactFields,
  FreshdeskTicketFields,
  FreshdeskTimeEntryFields,
} from '@/tools/freshdesk/types'
import { freshdeskBoolean, freshdeskTimeSpent } from '@/tools/freshdesk/utils'
import {
  freshworksArray,
  freshworksBody,
  freshworksList,
  freshworksObject,
  freshworksWholeNumber,
} from '@/tools/shared/freshworks'
import type { ToolConfig } from '@/tools/types'

export const FRESHDESK_TICKET_ID_PARAM = {
  ticketId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Ticket ID, such as 12',
  },
} as const satisfies ToolConfig['params']

export const FRESHDESK_CONTACT_ID_PARAM = {
  contactId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Contact ID',
  },
} as const satisfies ToolConfig['params']

export const FRESHDESK_COMPANY_ID_PARAM = {
  companyId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Company ID',
  },
} as const satisfies ToolConfig['params']

/** The word to look up in a name search, matched from the start of a word, ignoring case. */
export const FRESHDESK_TERM_PARAM = {
  term: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Start of a word in the name, such as Jon',
  },
} as const satisfies ToolConfig['params']

/** Fields of tickets that Create and Update share, as Update takes them. */
export const FRESHDESK_TICKET_PARAMS = {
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
    description: "Requester's email address; a new contact is added when none has it",
  },
  requesterId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Contact ID of an existing requester, instead of an email',
  },
  phone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Requester's phone number; requesterName is then required without an email",
  },
  twitterId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Requester's Twitter handle",
  },
  facebookId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Requester's Facebook ID, of an existing contact",
  },
  uniqueExternalId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Requester's external ID",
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
  source: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Channel: 1 email, 2 portal, 3 phone, 7 chat, 9 feedback widget, 10 outbound email',
  },
  ticketType: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Ticket type, such as Question, Incident, Problem or Feature Request',
  },
  responderId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the agent to assign',
  },
  groupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the group to assign',
  },
  companyId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: "ID of the requester's company; needs the Multiple Companies feature",
  },
  productId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Product ID',
  },
  emailConfigId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the support email address the ticket uses',
  },
  parentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of a parent ticket, which makes this ticket its child',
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
    description: 'Comma-separated tags; replaces the existing tags on update',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name, such as {"cf_region": "EMEA"}',
  },
  internalAgentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the internal agent to assign',
  },
  internalGroupId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the internal group to assign',
  },
  lookupParameter: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'How custom object lookup fields are given: display_id (default) or primary_field_value',
  },
} as const satisfies ToolConfig['params']

export function freshdeskTicketBody(params: FreshdeskTicketFields): Record<string, unknown> {
  return freshworksBody({
    subject: params.subject,
    description: params.description,
    email: params.email?.trim(),
    requester_id: freshworksWholeNumber(params.requesterId, 'requesterId'),
    phone: params.phone?.trim(),
    twitter_id: params.twitterId?.trim(),
    facebook_id: params.facebookId?.trim(),
    unique_external_id: params.uniqueExternalId?.trim(),
    name: params.requesterName,
    status: freshworksWholeNumber(params.status, 'status'),
    priority: freshworksWholeNumber(params.priority, 'priority'),
    source: freshworksWholeNumber(params.source, 'source'),
    type: params.ticketType,
    responder_id: freshworksWholeNumber(params.responderId, 'responderId'),
    group_id: freshworksWholeNumber(params.groupId, 'groupId'),
    company_id: freshworksWholeNumber(params.companyId, 'companyId'),
    product_id: freshworksWholeNumber(params.productId, 'productId'),
    email_config_id: freshworksWholeNumber(params.emailConfigId, 'emailConfigId'),
    parent_id: freshworksWholeNumber(params.parentId, 'parentId'),
    due_by: params.dueBy?.trim(),
    fr_due_by: params.firstResponseDueBy?.trim(),
    cc_emails: freshworksList(params.ccEmails, 'ccEmails'),
    tags: freshworksList(params.tags, 'tags'),
    custom_fields: freshworksObject(params.customFields, 'customFields'),
    internal_agent_id: freshworksWholeNumber(params.internalAgentId, 'internalAgentId'),
    internal_group_id: freshworksWholeNumber(params.internalGroupId, 'internalGroupId'),
    lookup_parameter: params.lookupParameter?.trim(),
  })
}

const REQUESTER_FIELDS = [
  'requester_id',
  'email',
  'facebook_id',
  'phone',
  'twitter_id',
  'unique_external_id',
] as const

/**
 * A new ticket needs someone to raise it. Status and priority get Freshdesk's documented defaults,
 * 2 (open) and 1 (low).
 */
export function freshdeskNewTicketBody(params: FreshdeskTicketFields): Record<string, unknown> {
  const body = freshdeskTicketBody(params)
  if (!REQUESTER_FIELDS.some((field) => body[field] !== undefined)) {
    throw new Error(
      'Provide the email, requesterId, phone, twitterId, facebookId or uniqueExternalId of the requester'
    )
  }
  if (body.phone && !body.email && !body.name) {
    throw new Error('Provide requesterName when a phone number is given without an email')
  }
  return { ...body, status: body.status ?? 2, priority: body.priority ?? 1 }
}

export const FRESHDESK_CONTACT_PARAMS = {
  name: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Full name',
  },
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Primary email address, unique across contacts',
  },
  phone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Phone number',
  },
  mobile: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Mobile number',
  },
  twitterId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Twitter handle, unique across contacts',
  },
  uniqueExternalId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'External ID, unique across contacts',
  },
  otherEmails: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated additional email addresses',
  },
  companyId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the primary company',
  },
  viewAllTickets: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: "Whether the contact can see all of their company's tickets",
  },
  otherCompanies: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Additional companies, such as [{"company_id": 25, "view_all_tickets": true}]; needs the Multiple Companies feature',
  },
  address: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Address',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Short description',
  },
  jobTitle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Job title',
  },
  language: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Language code, such as en; needs the Multiple Language feature',
  },
  timeZone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Time zone, such as Eastern Time (US & Canada); needs Multiple Time Zones',
  },
  tags: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated tags; replaces the existing tags on update',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name; dates as YYYY-MM-DD',
  },
} as const satisfies ToolConfig['params']

export function freshdeskContactBody(params: FreshdeskContactFields): Record<string, unknown> {
  return freshworksBody({
    name: params.name,
    email: params.email?.trim(),
    phone: params.phone?.trim(),
    mobile: params.mobile?.trim(),
    twitter_id: params.twitterId?.trim(),
    unique_external_id: params.uniqueExternalId?.trim(),
    other_emails: freshworksList(params.otherEmails, 'otherEmails'),
    company_id: freshworksWholeNumber(params.companyId, 'companyId'),
    view_all_tickets: freshdeskBoolean(params.viewAllTickets, 'viewAllTickets'),
    other_companies: freshworksArray(params.otherCompanies, 'otherCompanies'),
    address: params.address,
    description: params.description,
    job_title: params.jobTitle,
    language: params.language?.trim(),
    time_zone: params.timeZone?.trim(),
    tags: freshworksList(params.tags, 'tags'),
    custom_fields: freshworksObject(params.customFields, 'customFields'),
  })
}

export const FRESHDESK_COMPANY_PARAMS = {
  name: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Company name, unique across companies',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Description',
  },
  domains: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated email domains; contacts with these domains join the company. Replaces the existing list on update',
  },
  note: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Note about the company',
  },
  healthScore: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Health score, such as Happy, Doing okay or At risk',
  },
  accountTier: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Account tier, such as Basic, Premium or Enterprise',
  },
  renewalDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Renewal date (YYYY-MM-DD)',
  },
  industry: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Industry',
  },
  customFields: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Custom field values by field name; dates as YYYY-MM-DD',
  },
} as const satisfies ToolConfig['params']

export function freshdeskCompanyBody(params: FreshdeskCompanyFields): Record<string, unknown> {
  return freshworksBody({
    name: params.name,
    description: params.description,
    domains: freshworksList(params.domains, 'domains'),
    note: params.note,
    health_score: params.healthScore,
    account_tier: params.accountTier,
    renewal_date: params.renewalDate?.trim(),
    industry: params.industry,
    custom_fields: freshworksObject(params.customFields, 'customFields'),
  })
}

export const FRESHDESK_TIME_ENTRY_PARAMS = {
  agentId: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'ID of the agent the time belongs to; one agent runs one timer at a time',
  },
  billable: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the time is billable (default true)',
  },
  note: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'What the time was spent on',
  },
  timeSpent: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Time spent as hh:mm, such as 01:30',
  },
  timerRunning: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description: 'Whether the timer runs',
  },
  startTime: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When the timer started (ISO 8601), not in the future',
  },
  executedAt: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'When the work was done (ISO 8601)',
  },
} as const satisfies ToolConfig['params']

export const FRESHDESK_ARTICLE_PARAMS = {
  title: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Article title',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Article content as HTML',
  },
  status: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Status: 1 draft, 2 published',
  },
  tags: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Comma-separated tags',
  },
  seoData: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: 'Search engine fields: meta_title, meta_description and meta_keywords',
  },
} as const satisfies ToolConfig['params']

export const FRESHDESK_TIME_ENTRY_ID_PARAM = {
  timeEntryId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Time entry ID',
  },
} as const satisfies ToolConfig['params']

export function freshdeskTimeEntryBody(params: FreshdeskTimeEntryFields): Record<string, unknown> {
  return freshworksBody({
    agent_id: freshworksWholeNumber(params.agentId, 'agentId'),
    billable: freshdeskBoolean(params.billable, 'billable'),
    note: params.note,
    time_spent: freshdeskTimeSpent(params.timeSpent),
    timer_running: freshdeskBoolean(params.timerRunning, 'timerRunning'),
    start_time: params.startTime?.trim(),
    executed_at: params.executedAt?.trim(),
  })
}

export function freshdeskArticleBody(params: FreshdeskArticleFields): Record<string, unknown> {
  return freshworksBody({
    title: params.title,
    description: params.description,
    status: freshworksWholeNumber(params.status, 'status'),
    tags: freshworksList(params.tags, 'tags'),
    seo_data: freshworksObject(params.seoData, 'seoData'),
  })
}

export const FRESHDESK_ARTICLE_ID_PARAM = {
  articleId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Article ID',
  },
} as const satisfies ToolConfig['params']
