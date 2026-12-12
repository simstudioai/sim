import { isRecordLike, toRecord } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type { FreshserviceAuthParams, FreshserviceTicketFields } from '@/tools/freshservice/types'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'

export const FRESHSERVICE_ERROR_EXTRACTOR = ErrorExtractorId.FRESHSERVICE_ERRORS

/** Freshservice tools authenticate with a saved API key bound to one account domain. */
export const FRESHSERVICE_OAUTH = {
  required: true,
  provider: 'freshservice',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
} as const

export const FRESHSERVICE_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'API key resolved from the selected Freshservice credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Freshservice domain bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const FRESHSERVICE_PAGE_PARAMS = {
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
  },
  perPage: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page, from 1 to 100 (default 30)',
  },
} as const satisfies ToolConfig['params']

const FRESHSERVICE_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.freshservice\.com$/

/**
 * The bare `account.freshservice.com` host of a typed domain. Freshservice serves its API only
 * there, never on a customer's custom domain, so any other host is refused: the API key must not
 * reach it.
 */
export function normalizeFreshserviceDomain(value: string): string {
  const domain = value
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
  if (!FRESHSERVICE_DOMAIN.test(domain)) {
    throw new Error('Enter your Freshservice domain, such as acme.freshservice.com')
  }
  return domain
}

export function freshserviceUrl(
  domain: string,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  const url = new URL(`https://${normalizeFreshserviceDomain(domain)}/api/v2${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/** Freshservice takes the API key as the Basic username; the password is ignored. */
export function freshserviceHeaders(params: Pick<FreshserviceAuthParams, 'accessToken'>) {
  return {
    Authorization: `Basic ${Buffer.from(`${params.accessToken.trim()}:X`).toString('base64')}`,
    Accept: 'application/json',
  }
}

export function freshserviceJsonHeaders(params: FreshserviceAuthParams) {
  return { ...freshserviceHeaders(params), 'Content-Type': 'application/json' }
}

const FRESHSERVICE_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
} as const satisfies HttpRedirectPolicy

const FRESHSERVICE_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const FRESHSERVICE_READ = {
  method: 'GET',
  headers: freshserviceHeaders,
  redirectPolicy: () => FRESHSERVICE_REDIRECT_POLICY,
  retry: FRESHSERVICE_RETRY,
} as const

/** Headers and redirect handling of a tool that sends a JSON body. Writes are never retried. */
export const FRESHSERVICE_WRITE = {
  headers: freshserviceJsonHeaders,
  redirectPolicy: () => FRESHSERVICE_REDIRECT_POLICY,
} as const

/**
 * The number in a Freshservice ID. Accepts the display form Freshservice shows people and sends
 * from its workflows (`INC-12`, `#SR-3`), which its API does not take. Returns `null` for
 * anything else, so nothing but digits ever reaches a URL path.
 */
export function parseFreshserviceId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const digits = /^#?(?:[A-Za-z]{1,10}-)?([1-9]\d{0,18})$/.exec(String(value).trim())
  return digits ? digits[1] : null
}

export function freshserviceId(value: unknown, name: string): string {
  const id = parseFreshserviceId(value)
  if (!id) throw new Error(`${name} must be a Freshservice ID, such as 12 or INC-12`)
  return id
}

export function freshserviceNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be a whole number`)
  return parsed
}

export function freshservicePage(params: { page?: number; perPage?: number }, maximum = 100) {
  const page = freshserviceNumber(params.page, 'page')
  const perPage = freshserviceNumber(params.perPage, 'perPage')
  if (page !== undefined && page < 1) throw new Error('page must be 1 or more')
  if (perPage !== undefined && (perPage < 1 || perPage > maximum)) {
    throw new Error(`perPage must be from 1 to ${maximum}`)
  }
  return { page, per_page: perPage }
}

/** Freshservice names the next page in the `link` header and omits the header on the last page. */
export function freshserviceNextPage(response: Response): number | null {
  const next = /<([^>]+)>\s*;\s*rel="?next"?/.exec(response.headers.get('link') ?? '')
  if (!next) return null
  const page = Number(new URLSearchParams(next[1].split('?')[1]).get('page'))
  return Number.isInteger(page) && page > 0 ? page : null
}

const SEARCH_PAGE_SIZE = 30

/** The next page of a search, which reports a total and always returns 30 results per page. */
export function freshserviceNextPageOf(total: unknown, page = 1): number | null {
  const current = Number(page) || 1
  return typeof total === 'number' && total > current * SEARCH_PAGE_SIZE ? current + 1 : null
}

const MAX_QUERY_LENGTH = 512

/** Freshservice takes a filter query wrapped in double quotes and at most 512 characters long. */
export function freshserviceQuery(value: string): string {
  const query = value.trim().replace(/^"(.*)"$/s, '$1')
  if (!query) throw new Error('query is required')
  if (query.length > MAX_QUERY_LENGTH) {
    throw new Error(`query must be at most ${MAX_QUERY_LENGTH} characters`)
  }
  return `"${query}"`
}

function parseJson(value: unknown, name: string): unknown {
  if (typeof value !== 'string') return value
  if (!value.trim()) return undefined
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${name} must be valid JSON`)
  }
}

export function freshserviceObject(
  value: unknown,
  name: string
): Record<string, unknown> | undefined {
  const parsed = parseJson(value, name)
  if (parsed === undefined || parsed === null) return undefined
  if (!isRecordLike(parsed)) throw new Error(`${name} must be a JSON object`)
  return parsed
}

export function freshserviceArray(value: unknown, name: string): unknown[] | undefined {
  const parsed = parseJson(value, name)
  if (parsed === undefined || parsed === null) return undefined
  if (!Array.isArray(parsed)) throw new Error(`${name} must be a JSON array`)
  return parsed
}

/** A list given as an array, a JSON array, or comma-separated text. */
export function freshserviceList(value: unknown): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const entries = Array.isArray(value)
    ? value
    : String(value).trim().startsWith('[')
      ? (freshserviceArray(value, 'list') ?? [])
      : String(value).split(',')
  return entries.map((entry) => String(entry).trim()).filter(Boolean)
}

export function freshserviceIds(value: unknown, name: string): number[] | undefined {
  return freshserviceList(value)?.map((entry) => Number(freshserviceId(entry, name)))
}

/** Drops fields that were left empty: Freshservice rejects a body with fields it does not expect. */
export function freshserviceBody(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  )
}

export function freshserviceTicketBody(params: FreshserviceTicketFields): Record<string, unknown> {
  return freshserviceBody({
    subject: params.subject,
    description: params.description,
    email: params.email?.trim(),
    requester_id: freshserviceNumber(params.requesterId, 'requesterId'),
    phone: String(params.phone ?? '').trim(),
    name: params.requesterName,
    status: freshserviceNumber(params.status, 'status'),
    priority: freshserviceNumber(params.priority, 'priority'),
    urgency: freshserviceNumber(params.urgency, 'urgency'),
    impact: freshserviceNumber(params.impact, 'impact'),
    source: freshserviceNumber(params.source, 'source'),
    category: params.category,
    sub_category: params.subCategory,
    item_category: params.itemCategory,
    group_id: freshserviceNumber(params.groupId, 'groupId'),
    responder_id: freshserviceNumber(params.responderId, 'responderId'),
    department_id: freshserviceNumber(params.departmentId, 'departmentId'),
    due_by: params.dueBy,
    fr_due_by: params.firstResponseDueBy,
    cc_emails: freshserviceList(params.ccEmails),
    tags: freshserviceList(params.tags),
    custom_fields: freshserviceObject(params.customFields, 'customFields'),
  })
}

/** A new ticket needs someone to raise it, and Freshservice requires a status and a priority. */
export function freshserviceNewTicketBody(
  params: FreshserviceTicketFields & { workspaceId?: number; assetIds?: string }
): Record<string, unknown> {
  const body = freshserviceTicketBody(params)
  if (!body.email && !body.requester_id && !body.phone) {
    throw new Error('Provide the email, requesterId or phone of the person raising the ticket')
  }
  if (body.phone && !body.email && !body.requester_id && !body.name) {
    throw new Error('Provide requesterName when only a phone number identifies the requester')
  }
  return freshserviceBody({
    ...body,
    status: body.status ?? 2,
    priority: body.priority ?? 1,
    workspace_id: freshserviceNumber(params.workspaceId, 'workspaceId'),
    assets: freshserviceIds(params.assetIds, 'assetIds')?.map((id) => ({ display_id: id })),
  })
}

const TASK_PATHS = {
  ticket: 'tickets',
  problem: 'problems',
  change: 'changes',
  release: 'releases',
} as const

const APPROVAL_PATHS = { ticket: 'tickets', change: 'changes' } as const

function recordPath(
  paths: Record<string, string>,
  params: { recordType?: string; recordId: string }
): string {
  const type = params.recordType?.trim() || 'ticket'
  if (!Object.hasOwn(paths, type)) {
    throw new Error(`recordType must be one of: ${Object.keys(paths).join(', ')}`)
  }
  return `/${paths[type]}/${freshserviceId(params.recordId, 'recordId')}`
}

/** Path of a record that holds tasks: a ticket, problem, change or release. */
export function freshserviceTaskPath(params: { recordType?: string; recordId: string }): string {
  return `${recordPath(TASK_PATHS, params)}/tasks`
}

/** Path of a record that can be sent for approval: a ticket or a change. */
export function freshserviceApprovalPath(params: {
  recordType?: string
  recordId: string
}): string {
  return recordPath(APPROVAL_PATHS, params)
}

/**
 * Reads the declared output fields from a Freshservice record, whose keys are the same names in
 * snake_case. An optional field the response left out stays out.
 */
export function mapFreshservice(
  value: unknown,
  properties: Record<string, OutputProperty>
): Record<string, unknown> {
  const source = toRecord(value)
  const mapped: Record<string, unknown> = {}
  for (const [name, property] of Object.entries(properties)) {
    const field = source[name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)]
    if (field === undefined && property.optional) continue
    mapped[name] = field ?? (property.type === 'array' ? [] : null)
  }
  return mapped
}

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

/** Queries, searches and filters return a fixed 30 per page and stop at page 40. */
const QUERY_PAGE_SIZE = 30
const QUERY_LAST_PAGE = 40

/**
 * The next page of a query result, from how many entries came back. Freshservice documents a full
 * page of 30 but no `link` header for these, so a full page means there may be more.
 */
export function freshserviceNextPageByCount(count: number, page: unknown): number | null {
  const current = Number(page) || 1
  return count >= QUERY_PAGE_SIZE && current < QUERY_LAST_PAGE ? current + 1 : null
}

/** Paging for a list that may be filtered: a filtered list takes no page size. */
export function freshserviceQueryPage(
  params: { page?: number; perPage?: number },
  filtered: boolean
): { page?: number; per_page?: number } {
  return filtered ? { page: freshservicePage(params).page } : freshservicePage(params)
}

/** The next page from a `{current_page, total_pages}` summary. */
export function freshserviceNextPageFromMeta(meta: unknown): number | null {
  const { current_page: current, total_pages: total } = toRecord(meta)
  return typeof current === 'number' && typeof total === 'number' && current < total
    ? current + 1
    : null
}

const RECORD_KINDS = { problem: 'problems', change: 'changes', release: 'releases' } as const

/** A problem, change or release: the record types that share fields and notes. */
export function freshserviceRecordKind(value: unknown): keyof typeof RECORD_KINDS {
  const kind = String(value ?? '').trim()
  if (!Object.hasOwn(RECORD_KINDS, kind)) {
    throw new Error('recordType must be one of: problem, change, release')
  }
  return kind as keyof typeof RECORD_KINDS
}

/** Path of a problem, change or release. */
export function freshserviceRecordPath(params: { recordType: string; recordId: string }): string {
  return `/${RECORD_KINDS[freshserviceRecordKind(params.recordType)]}/${freshserviceId(params.recordId, 'recordId')}`
}

/** The IT Asset Management collection: assets (default) or devices. */
export function freshserviceItamKind(value: unknown): 'assets' | 'devices' {
  const kind = String(value ?? '').trim() || 'assets'
  if (kind !== 'assets' && kind !== 'devices') {
    throw new Error('recordType must be assets or devices')
  }
  return kind
}

/** Onboarding (default) or offboarding. */
export function freshserviceLifecycleKind(value: unknown): 'onboarding' | 'offboarding' {
  const kind = String(value ?? '').trim() || 'onboarding'
  if (kind !== 'onboarding' && kind !== 'offboarding') {
    throw new Error('requestType must be onboarding or offboarding')
  }
  return kind
}

export function freshserviceLifecyclePath(value: unknown): string {
  return `/${freshserviceLifecycleKind(value)}_requests`
}

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Background job IDs are UUIDs; nothing else reaches the path. */
export function freshserviceJobId(value: unknown): string {
  const id = String(value ?? '').trim()
  if (!JOB_ID.test(id)) throw new Error('jobId must be the job ID from Create Relationships')
  return id
}
