import { createLogger } from '@sim/logger'
import { isPlainRecord, toRecord } from '@sim/utils/object'
import { savedCredentialTokenParam } from '@/tools/shared/saved-credentials'
import type { OutputProperty, ToolConfig } from '@/tools/types'

const logger = createLogger('Zendesk')

// Base params - following Sentry pattern where subdomain is user-provided

export interface ZendeskPaginationParams {
  perPage?: string
  pageAfter?: string
}

export interface ZendeskPagingInfo {
  after_cursor: string | null
  has_more: boolean
  next_page?: string | null
}

/**
 * Builds a Zendesk API URL. The subdomain can come from workflow input, so a value that would send
 * the request and its credentials to a host outside zendesk.com (`evil.example/`) is refused.
 */
export function buildZendeskUrl(subdomain: string, path: string): string {
  const url = `https://${subdomain}.zendesk.com/api/v2${path}`
  if (!URL.parse(url)?.hostname.endsWith('.zendesk.com')) {
    throw new Error('Invalid Zendesk subdomain: use "acme" for acme.zendesk.com')
  }
  return url
}

/** Every input that decides how a Zendesk request authenticates. */
export interface ZendeskAuthParams {
  email?: string
  apiToken?: string
  /** Set by the executor from a saved Zendesk credential, never by the caller. */
  accessToken?: string
  /** `basic` when the saved credential is an API token sign-in; absent means a bearer token. */
  authStyle?: string
}

/**
 * The Basic credential a Zendesk API token signs in with: `{email}/token:{apiToken}`, base64
 * encoded. A saved credential stores exactly this, so saved and inline sign-ins never differ.
 * @see https://developer.zendesk.com/api-reference/introduction/security-and-auth/
 */
export function zendeskApiTokenCredential(email: string, apiToken: string): string {
  return Buffer.from(`${email}/token:${apiToken}`).toString('base64')
}

/**
 * The Authorization header a Zendesk request sends. A saved credential resolves to either an
 * OAuth bearer token or the already-encoded API-token Basic credential; without one, the
 * block's own email and API token sign in exactly as before.
 */
export function zendeskAuthorization(params: ZendeskAuthParams): string {
  if (params.accessToken) {
    return params.authStyle === 'basic'
      ? `Basic ${params.accessToken}`
      : `Bearer ${params.accessToken}`
  }
  return `Basic ${zendeskApiTokenCredential(params.email ?? '', params.apiToken ?? '')}`
}

/** Hidden params a saved Zendesk credential fills; every Zendesk tool declares them. */
export const ZENDESK_CREDENTIAL_PARAMS = {
  accessToken: savedCredentialTokenParam('Zendesk'),
  authStyle: {
    type: 'string',
    required: false,
    visibility: 'hidden',
    description: 'Token type injected by the executor from the selected Zendesk credential',
  },
} satisfies ToolConfig['params']

/**
 * The sign-in inputs and subdomain of a Zendesk account, with the hidden params a saved credential
 * fills in place of the email and API token.
 */
export const ZENDESK_ACCOUNT_PARAMS = {
  ...ZENDESK_CREDENTIAL_PARAMS,
  email: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'Your Zendesk email address',
  },
  apiToken: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'Zendesk API token',
  },
  subdomain: {
    type: 'string',
    required: true,
    visibility: 'user-only',
    description: 'Your Zendesk subdomain',
  },
} satisfies ToolConfig['params']

/** Paging inputs for endpoints built with {@link cursorPageQuery}. */
export const ZENDESK_CURSOR_PARAMS = {
  perPage: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page as a number string (default: "100", max: "100")',
  },
  pageAfter: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Cursor from a previous response to fetch the next page of results',
  },
} satisfies ToolConfig['params']

/** The inputs every Zendesk tool takes to reach an account. */
export interface ZendeskAccountParams extends ZendeskAuthParams {
  subdomain: string
}

export interface ZendeskListResponse<T extends string> {
  success: boolean
  output: Record<T, Record<string, unknown>[]> & {
    paging: ZendeskPagingInfo
    metadata: { total_returned: number; has_more: boolean }
    success: boolean
  }
}

export function zendeskJsonHeaders(params: ZendeskAuthParams): Record<string, string> {
  return { Authorization: zendeskAuthorization(params), 'Content-Type': 'application/json' }
}

/**
 * Throws the most specific message a Zendesk error body carries. Zendesk returns either
 * `{ error, description, details }` (where `error` is a code such as `RecordInvalid`, or an
 * object with `title`/`message`) or `{ errors: [{ title, detail }] }`.
 * @see https://developer.zendesk.com/api-reference/introduction/requests/#400-range
 */
export function handleZendeskError(data: unknown, status: number, operation: string): never {
  logger.error(`Zendesk API request failed for ${operation}`, { data, status })

  const body = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value ? value : undefined
  const error = body.error
  const errorObject =
    error && typeof error === 'object' ? (error as Record<string, unknown>) : undefined
  const firstError = Array.isArray(body.errors)
    ? (body.errors[0] as Record<string, unknown> | undefined)
    : undefined
  const summary =
    text(body.description) ??
    text(errorObject?.message) ??
    text(errorObject?.title) ??
    text(firstError?.detail) ??
    text(firstError?.title) ??
    text(error) ??
    text(body.message) ??
    `HTTP ${status}`
  const code = text(error)
  const details = body.details ? ` ${JSON.stringify(body.details)}` : ''
  const prefix = code && code !== summary ? `${code}: ` : ''
  throw new Error(`Zendesk ${operation} failed: ${prefix}${summary}${details}`)
}

/**
 * Appends cursor-based pagination query params.
 * Zendesk uses bracket notation: `page[size]` and `page[after]`.
 */
export function appendCursorPaginationParams(
  queryParams: URLSearchParams,
  params: ZendeskPaginationParams
): void {
  if (params.perPage) queryParams.append('page[size]', params.perPage)
  if (params.pageAfter) queryParams.append('page[after]', params.pageAfter)
}

/**
 * A cursor page's query. Zendesk falls back to offset pagination, which returns no cursor, when
 * `page[size]` is missing, so it is always sent.
 * @see https://developer.zendesk.com/api-reference/introduction/pagination/#using-cursor-pagination
 */
export function cursorPageQuery(params: ZendeskPaginationParams): URLSearchParams {
  const query = new URLSearchParams()
  appendCursorPaginationParams(query, { ...params, perPage: params.perPage || '100' })
  return query
}

/** Splits a comma-separated input, or an array passed in its place, into its entries. */
export function splitZendeskList(value: unknown, name: string): string[] {
  const entries: unknown[] = Array.isArray(value) ? value : [value ?? '']
  return entries
    .flatMap((entry) => {
      if (typeof entry !== 'string' && typeof entry !== 'number') {
        throw new Error(`${name} must be a comma-separated list of text values`)
      }
      return String(entry).split(',')
    })
    .map((entry) => entry.trim())
    .filter(Boolean)
}

/**
 * Reads an optional boolean that API callers may send as text. Anything unrecognized throws,
 * because these flags decide whether a customer is contacted.
 */
export function parseZendeskBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  throw new Error(`${name} must be true or false`)
}

/** Parses custom fields given as a JSON object or its string form. */
export function parseZendeskFields(value: unknown): Record<string, unknown> {
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      parsed = undefined
    }
  }
  if (!isPlainRecord(parsed)) throw new Error('Custom fields must be a JSON object')
  return parsed
}

/** Keeps the fields an output declares, with `null` for any Zendesk left out. */
export function pickDeclared(
  record: unknown,
  properties: Record<string, OutputProperty>
): Record<string, unknown> {
  const source = toRecord(record)
  return Object.fromEntries(Object.keys(properties).map((key) => [key, source[key] ?? null]))
}

/** Reads a successful response body; the tool executor has already thrown on a failed one. */
export async function readZendeskJson(response: Response): Promise<Record<string, unknown>> {
  return toRecord(await response.json())
}

/** The output of a paged list, with its records under `key`. */
export function zendeskListOutput<T extends string>(
  key: T,
  records: Record<string, unknown>[],
  paging: ZendeskPagingInfo
): ZendeskListResponse<T> {
  return {
    success: true,
    output: {
      [key]: records,
      paging,
      metadata: { total_returned: records.length, has_more: paging.has_more },
      success: true,
    } as ZendeskListResponse<T>['output'],
  }
}

/**
 * Extracts cursor-based pagination info from Zendesk API response.
 * Zendesk cursor-based responses include `meta.after_cursor`, `meta.has_more`, and `links.next`.
 */
export function extractCursorPagingInfo(data: Record<string, unknown>): ZendeskPagingInfo {
  const meta = (data.meta as Record<string, unknown>) || {}
  const links = (data.links as Record<string, unknown>) || {}
  return {
    after_cursor: (meta.after_cursor as string) ?? null,
    has_more: Boolean(meta.has_more),
    next_page: (links.next as string) ?? null,
  }
}

/**
 * Output definition for the "via" object in ticket responses.
 * Contains information about how the ticket was created.
 */
export const VIA_OUTPUT_PROPERTIES = {
  channel: {
    type: 'string',
    description: 'Channel through which the ticket was created (e.g., email, web, api)',
  },
  source: {
    type: 'object',
    description: 'Source details for the channel',
    properties: {
      from: {
        type: 'object',
        description: 'Information about the source sender',
        optional: true,
        properties: {
          address: {
            type: 'string',
            description: 'Email address or other identifier',
            optional: true,
          },
          name: { type: 'string', description: 'Name of the sender', optional: true },
        },
      },
      to: {
        type: 'object',
        description: 'Information about the recipient',
        optional: true,
        properties: {
          address: {
            type: 'string',
            description: 'Email address or other identifier',
            optional: true,
          },
          name: { type: 'string', description: 'Name of the recipient', optional: true },
        },
      },
      rel: { type: 'string', description: 'Relationship type', optional: true },
    },
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for custom field entries in ticket responses
 */
export const CUSTOM_FIELD_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Custom field ID' },
  value: { type: 'string', description: 'Custom field value' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for satisfaction rating in ticket responses
 */
export const SATISFACTION_RATING_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Satisfaction rating ID', optional: true },
  score: { type: 'string', description: 'Rating score (e.g., good, bad, offered, unoffered)' },
  comment: { type: 'string', description: 'Comment left with the rating', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete ticket object output properties based on Zendesk API documentation.
 * @see https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/
 */
export const TICKET_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Automatically assigned ticket ID' },
  url: { type: 'string', description: 'API URL of the ticket' },
  external_id: {
    type: 'string',
    description: 'External ID for linking to external records',
    optional: true,
  },
  via: {
    type: 'object',
    description: 'How the ticket was created',
    properties: VIA_OUTPUT_PROPERTIES,
  },
  created_at: { type: 'string', description: 'When the ticket was created (ISO 8601 format)' },
  updated_at: { type: 'string', description: 'When the ticket was last updated (ISO 8601 format)' },
  type: {
    type: 'string',
    description: 'Ticket type (problem, incident, question, task)',
    optional: true,
  },
  subject: { type: 'string', description: 'Subject of the ticket' },
  raw_subject: { type: 'string', description: 'Subject of the ticket as entered by the requester' },
  description: { type: 'string', description: 'Read-only first comment on the ticket' },
  priority: {
    type: 'string',
    description: 'Priority level (low, normal, high, urgent)',
    optional: true,
  },
  status: {
    type: 'string',
    description: 'Ticket status (new, open, pending, hold, solved, closed)',
  },
  recipient: { type: 'string', description: 'Original recipient email address', optional: true },
  requester_id: { type: 'number', description: 'User ID of the ticket requester' },
  submitter_id: { type: 'number', description: 'User ID of the ticket submitter' },
  assignee_id: {
    type: 'number',
    description: 'User ID of the agent assigned to the ticket',
    optional: true,
  },
  organization_id: {
    type: 'number',
    description: 'Organization ID of the requester',
    optional: true,
  },
  group_id: { type: 'number', description: 'Group ID assigned to the ticket', optional: true },
  collaborator_ids: {
    type: 'array',
    description: 'User IDs of collaborators (CC)',
    items: { type: 'number', description: 'Collaborator user ID' },
  },
  follower_ids: {
    type: 'array',
    description: 'User IDs of followers',
    items: { type: 'number', description: 'Follower user ID' },
  },
  email_cc_ids: {
    type: 'array',
    description: 'User IDs of email CCs',
    items: { type: 'number', description: 'Email CC user ID' },
  },
  forum_topic_id: {
    type: 'number',
    description: 'Topic ID in the community forum',
    optional: true,
  },
  problem_id: {
    type: 'number',
    description: 'For incident tickets, the ID of the associated problem ticket',
    optional: true,
  },
  has_incidents: { type: 'boolean', description: 'Whether the ticket has incident tickets linked' },
  is_public: { type: 'boolean', description: 'Whether the first comment is public' },
  due_at: {
    type: 'string',
    description: 'Due date for task tickets (ISO 8601 format)',
    optional: true,
  },
  tags: {
    type: 'array',
    description: 'Tags associated with the ticket',
    items: { type: 'string', description: 'Tag name' },
  },
  custom_fields: {
    type: 'array',
    description: 'Custom ticket fields',
    items: {
      type: 'object',
      properties: CUSTOM_FIELD_OUTPUT_PROPERTIES,
    },
  },
  custom_status_id: { type: 'number', description: 'Custom status ID', optional: true },
  satisfaction_rating: {
    type: 'object',
    description: 'Customer satisfaction rating',
    optional: true,
    properties: SATISFACTION_RATING_OUTPUT_PROPERTIES,
  },
  sharing_agreement_ids: {
    type: 'array',
    description: 'Sharing agreement IDs',
    items: { type: 'number', description: 'Sharing agreement ID' },
  },
  followup_ids: {
    type: 'array',
    description: 'IDs of follow-up tickets',
    items: { type: 'number', description: 'Follow-up ticket ID' },
  },
  brand_id: { type: 'number', description: 'Brand ID the ticket belongs to' },
  allow_attachments: { type: 'boolean', description: 'Whether attachments are allowed' },
  allow_channelback: { type: 'boolean', description: 'Whether channelback is enabled' },
  from_messaging_channel: {
    type: 'boolean',
    description: 'Whether the ticket originated from a messaging channel',
  },
  ticket_form_id: { type: 'number', description: 'Ticket form ID', optional: true },
  generated_timestamp: { type: 'number', description: 'Unix timestamp of the ticket generation' },
} as const satisfies Record<string, OutputProperty>

/**
 * Output definition for user photo object
 */
export const USER_PHOTO_OUTPUT_PROPERTIES = {
  content_url: { type: 'string', description: 'URL to the photo' },
  file_name: { type: 'string', description: 'Photo file name' },
  size: { type: 'number', description: 'File size in bytes' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete user object output properties based on Zendesk API documentation.
 * @see https://developer.zendesk.com/api-reference/ticketing/users/users/
 */
export const USER_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Automatically assigned user ID' },
  url: { type: 'string', description: 'API URL of the user' },
  name: { type: 'string', description: 'User name' },
  email: { type: 'string', description: 'Primary email address' },
  created_at: { type: 'string', description: 'When the user was created (ISO 8601 format)' },
  updated_at: { type: 'string', description: 'When the user was last updated (ISO 8601 format)' },
  time_zone: { type: 'string', description: 'Time zone (e.g., Eastern Time (US & Canada))' },
  iana_time_zone: { type: 'string', description: 'IANA time zone (e.g., America/New_York)' },
  phone: { type: 'string', description: 'Phone number', optional: true },
  shared_phone_number: { type: 'boolean', description: 'Whether the phone number is shared' },
  photo: {
    type: 'object',
    description: 'User photo details',
    optional: true,
    properties: USER_PHOTO_OUTPUT_PROPERTIES,
  },
  locale: { type: 'string', description: 'Locale (e.g., en-US)' },
  locale_id: { type: 'number', description: 'Locale ID' },
  organization_id: { type: 'number', description: 'Primary organization ID', optional: true },
  role: { type: 'string', description: 'User role (end-user, agent, admin)' },
  role_type: { type: 'number', description: 'Role type identifier', optional: true },
  custom_role_id: { type: 'number', description: 'Custom role ID', optional: true },
  active: { type: 'boolean', description: 'Whether the user is active (false if deleted)' },
  verified: { type: 'boolean', description: 'Whether any user identity has been verified' },
  alias: { type: 'string', description: 'Alias displayed to end users', optional: true },
  details: { type: 'string', description: 'Details about the user', optional: true },
  notes: { type: 'string', description: 'Notes about the user', optional: true },
  signature: { type: 'string', description: 'User signature for email replies', optional: true },
  default_group_id: {
    type: 'number',
    description: 'Default group ID for the user',
    optional: true,
  },
  tags: {
    type: 'array',
    description: 'Tags associated with the user',
    items: { type: 'string', description: 'Tag name' },
  },
  external_id: {
    type: 'string',
    description: 'External ID for linking to external records',
    optional: true,
  },
  restricted_agent: { type: 'boolean', description: 'Whether the agent has restrictions' },
  suspended: { type: 'boolean', description: 'Whether the user is suspended' },
  moderator: { type: 'boolean', description: 'Whether the user has moderator permissions' },
  chat_only: { type: 'boolean', description: 'Whether the user is a chat-only agent' },
  only_private_comments: {
    type: 'boolean',
    description: 'Whether the user can only create private comments',
  },
  two_factor_auth_enabled: { type: 'boolean', description: 'Whether two-factor auth is enabled' },
  last_login_at: {
    type: 'string',
    description: 'Last login time (ISO 8601 format)',
    optional: true,
  },
  ticket_restriction: {
    type: 'string',
    description: 'Ticket access restriction (organization, groups, assigned, requested)',
    optional: true,
  },
  user_fields: {
    type: 'json',
    description: 'Custom user fields (dynamic key-value pairs)',
    optional: true,
  },
  shared: { type: 'boolean', description: 'Whether the user is shared from a different Zendesk' },
  shared_agent: {
    type: 'boolean',
    description: 'Whether the agent is shared from a different Zendesk',
  },
  remote_photo_url: { type: 'string', description: 'URL to a remote photo', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete organization object output properties based on Zendesk API documentation.
 * @see https://developer.zendesk.com/api-reference/ticketing/organizations/organizations/
 */
export const ORGANIZATION_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Automatically assigned organization ID' },
  url: { type: 'string', description: 'API URL of the organization' },
  name: { type: 'string', description: 'Unique organization name' },
  domain_names: {
    type: 'array',
    description: 'Domain names for automatic user assignment',
    items: { type: 'string', description: 'Domain name' },
  },
  details: { type: 'string', description: 'Details about the organization', optional: true },
  notes: { type: 'string', description: 'Notes about the organization', optional: true },
  group_id: {
    type: 'number',
    description: 'Group ID for auto-routing new tickets',
    optional: true,
  },
  shared_tickets: { type: 'boolean', description: 'Whether end users can see each others tickets' },
  shared_comments: {
    type: 'boolean',
    description: 'Whether end users can see each others comments',
  },
  tags: {
    type: 'array',
    description: 'Tags associated with the organization',
    items: { type: 'string', description: 'Tag name' },
  },
  organization_fields: {
    type: 'json',
    description: 'Custom organization fields (dynamic key-value pairs)',
    optional: true,
  },
  created_at: {
    type: 'string',
    description: 'When the organization was created (ISO 8601 format)',
  },
  updated_at: {
    type: 'string',
    description: 'When the organization was last updated (ISO 8601 format)',
  },
  external_id: {
    type: 'string',
    description: 'External ID for linking to external records',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Pagination output properties for list endpoints
 */
export const PAGING_OUTPUT_PROPERTIES = {
  after_cursor: {
    type: 'string',
    description: 'Cursor for fetching the next page of results',
    optional: true,
  },
  has_more: { type: 'boolean', description: 'Whether more results are available' },
  next_page: { type: 'string', description: 'URL for next page of results', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete paging output definition
 */
export const PAGING_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Cursor-based pagination information',
  properties: PAGING_OUTPUT_PROPERTIES,
}

/**
 * Metadata output properties for list responses
 */
export const METADATA_OUTPUT_PROPERTIES = {
  total_returned: { type: 'number', description: 'Number of items returned in this response' },
  has_more: { type: 'boolean', description: 'Whether more items are available' },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete metadata output definition
 */
export const METADATA_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Response metadata',
  properties: METADATA_OUTPUT_PROPERTIES,
}

/**
 * Complete tickets array output definition with nested properties
 */
export const TICKETS_ARRAY_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Array of ticket objects',
  items: {
    type: 'object',
    properties: TICKET_OUTPUT_PROPERTIES,
  },
}

/**
 * Complete users array output definition with nested properties
 */
export const USERS_ARRAY_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Array of user objects',
  items: {
    type: 'object',
    properties: USER_OUTPUT_PROPERTIES,
  },
}

/**
 * Complete organizations array output definition with nested properties
 */
export const ORGANIZATIONS_ARRAY_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Array of organization objects',
  items: {
    type: 'object',
    properties: ORGANIZATION_OUTPUT_PROPERTIES,
  },
}

/**
 * Job status result item output properties for bulk operations.
 * @see https://developer.zendesk.com/api-reference/ticketing/ticket-management/job_statuses/
 */
export const JOB_RESULT_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'ID of the created or updated resource' },
  index: { type: 'number', description: 'Position of the result in the batch', optional: true },
  action: {
    type: 'string',
    description: 'Action performed (e.g., create, update)',
    optional: true,
  },
  success: { type: 'boolean', description: 'Whether the operation succeeded' },
  status: {
    type: 'string',
    description: 'Status message (e.g., Updated, Created)',
    optional: true,
  },
  error: { type: 'string', description: 'Error message if operation failed', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Job status output properties for bulk operation responses.
 * @see https://developer.zendesk.com/api-reference/ticketing/ticket-management/job_statuses/
 */
export const JOB_STATUS_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Automatically assigned job ID' },
  url: { type: 'string', description: 'URL to poll for status updates' },
  status: {
    type: 'string',
    description: 'Current job status (queued, working, failed, completed)',
  },
  job_type: { type: 'string', description: 'Category of background task' },
  total: { type: 'number', description: 'Total number of tasks in this job' },
  progress: { type: 'number', description: 'Number of tasks already completed' },
  message: { type: 'string', description: 'Message from the job worker', optional: true },
  results: {
    type: 'array',
    description: 'Array of result objects from the job. Some jobs return a single object instead',
    optional: true,
    items: {
      type: 'object',
      properties: JOB_RESULT_OUTPUT_PROPERTIES,
    },
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete job status output definition
 */
export const JOB_STATUS_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Job status object for bulk operations',
  properties: JOB_STATUS_OUTPUT_PROPERTIES,
}

/**
 * An attachment on a ticket comment.
 * @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket-attachments/#json-format
 */
export const ATTACHMENT_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Attachment ID' },
  file_name: { type: 'string', description: 'File name', optional: true },
  content_type: { type: 'string', description: 'MIME type', optional: true },
  content_url: {
    type: 'string',
    description: 'URL where the file can be downloaded; it may be hosted outside Zendesk',
    optional: true,
  },
  size: { type: 'number', description: 'File size in bytes', optional: true },
  inline: {
    type: 'boolean',
    description: 'Whether the file is shown inline in the comment',
    optional: true,
  },
  malware_scan_result: {
    type: 'string',
    description: 'Result of the malware scan',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * A ticket comment.
 * @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_comments/#json-format
 */
export const COMMENT_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Comment ID' },
  type: { type: 'string', description: 'Comment or VoiceComment', optional: true },
  author_id: { type: 'number', description: 'User ID of the comment author', optional: true },
  body: { type: 'string', description: 'Comment text', optional: true },
  html_body: { type: 'string', description: 'Comment formatted as HTML', optional: true },
  public: {
    type: 'boolean',
    description: 'Whether the comment is a public reply (true) or an internal note (false)',
    optional: true,
  },
  created_at: {
    type: 'string',
    description: 'When the comment was created (ISO 8601 format)',
    optional: true,
  },
  audit_id: {
    type: 'number',
    description: 'ID of the ticket audit that recorded the comment',
    optional: true,
  },
  via: {
    type: 'json',
    description: 'How the comment was created (channel, source)',
    optional: true,
  },
  attachments: {
    type: 'array',
    description: 'Files attached to the comment',
    optional: true,
    items: { type: 'object', properties: ATTACHMENT_OUTPUT_PROPERTIES },
  },
} as const satisfies Record<string, OutputProperty>

/**
 * A ticket audit: one update to a ticket and every change it made.
 * @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_audits/#json-format
 */
export const AUDIT_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Audit ID' },
  ticket_id: { type: 'number', description: 'Ticket ID', optional: true },
  author_id: { type: 'number', description: 'User ID of whoever made the update', optional: true },
  created_at: {
    type: 'string',
    description: 'When the update was made (ISO 8601 format)',
    optional: true,
  },
  via: { type: 'json', description: 'How the update was made (channel, source)', optional: true },
  events: {
    type: 'array',
    description:
      'What the update did. Fields depend on the event type, such as Comment (body, public) or Change (field_name, previous_value, value)',
    optional: true,
    items: { type: 'json', description: 'Audit event (id, type, and the fields of that type)' },
  },
} as const satisfies Record<string, OutputProperty>

/**
 * A ticket metric duration in minutes.
 * @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_metrics/#json-format
 */
const METRIC_MINUTES_OUTPUT_PROPERTIES = {
  business: { type: 'number', description: 'Minutes during business hours', optional: true },
  calendar: { type: 'number', description: 'Minutes during calendar hours', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * The response and resolution metrics of one ticket.
 * @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_metrics/#json-format
 */
export const TICKET_METRIC_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Ticket metric ID' },
  url: { type: 'string', description: 'API URL of the ticket metric', optional: true },
  ticket_id: { type: 'number', description: 'Ticket ID', optional: true },
  replies: {
    type: 'number',
    description: 'Number of public replies an agent added',
    optional: true,
  },
  reopens: {
    type: 'number',
    description: 'Number of times the ticket was reopened',
    optional: true,
  },
  assignee_stations: {
    type: 'number',
    description: 'Number of assignees the ticket had',
    optional: true,
  },
  group_stations: {
    type: 'number',
    description: 'Number of groups the ticket passed through',
    optional: true,
  },
  reply_time_in_minutes: {
    type: 'object',
    description: 'Minutes to the first reply',
    optional: true,
    properties: METRIC_MINUTES_OUTPUT_PROPERTIES,
  },
  reply_time_in_seconds: {
    type: 'object',
    description: 'Seconds to the first reply. Only available for Messaging tickets',
    optional: true,
    properties: {
      calendar: { type: 'number', description: 'Seconds during calendar hours', optional: true },
    },
  },
  first_resolution_time_in_minutes: {
    type: 'object',
    description: 'Minutes to the first resolution',
    optional: true,
    properties: METRIC_MINUTES_OUTPUT_PROPERTIES,
  },
  full_resolution_time_in_minutes: {
    type: 'object',
    description: 'Minutes to the full resolution',
    optional: true,
    properties: METRIC_MINUTES_OUTPUT_PROPERTIES,
  },
  agent_wait_time_in_minutes: {
    type: 'object',
    description: 'Minutes the agent spent waiting',
    optional: true,
    properties: METRIC_MINUTES_OUTPUT_PROPERTIES,
  },
  requester_wait_time_in_minutes: {
    type: 'object',
    description: 'Minutes the requester spent waiting',
    optional: true,
    properties: METRIC_MINUTES_OUTPUT_PROPERTIES,
  },
  on_hold_time_in_minutes: {
    type: 'object',
    description: 'Minutes spent on hold',
    optional: true,
    properties: METRIC_MINUTES_OUTPUT_PROPERTIES,
  },
  initially_assigned_at: {
    type: 'string',
    description: 'When the ticket was first assigned (ISO 8601 format)',
    optional: true,
  },
  assigned_at: {
    type: 'string',
    description: 'When the ticket was assigned (ISO 8601 format)',
    optional: true,
  },
  solved_at: {
    type: 'string',
    description: 'When the ticket was solved (ISO 8601 format)',
    optional: true,
  },
  status_updated_at: {
    type: 'string',
    description: 'When the status was last updated (ISO 8601 format)',
    optional: true,
  },
  custom_status_updated_at: {
    type: 'string',
    description: 'When the custom status was last updated (ISO 8601 format)',
    optional: true,
  },
  assignee_updated_at: {
    type: 'string',
    description: 'When the assignee last updated the ticket (ISO 8601 format)',
    optional: true,
  },
  requester_updated_at: {
    type: 'string',
    description: 'When the requester last updated the ticket (ISO 8601 format)',
    optional: true,
  },
  latest_comment_added_at: {
    type: 'string',
    description: 'When the latest comment was added (ISO 8601 format)',
    optional: true,
  },
  created_at: {
    type: 'string',
    description: 'When the metric record was created (ISO 8601 format)',
    optional: true,
  },
  updated_at: {
    type: 'string',
    description: 'When the metric record was last updated (ISO 8601 format)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * A view: a saved ticket filter.
 * @see https://developer.zendesk.com/api-reference/ticketing/business-rules/views/#json-format
 */
export const VIEW_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'View ID' },
  title: { type: 'string', description: 'View title', optional: true },
  description: { type: 'string', description: 'View description', optional: true },
  active: { type: 'boolean', description: 'Whether the view is active', optional: true },
  default: { type: 'boolean', description: 'Whether it is a default view', optional: true },
  position: { type: 'number', description: 'Position of the view', optional: true },
  conditions: {
    type: 'json',
    description: 'Conditions a ticket must meet to appear in the view',
    optional: true,
  },
  restriction: {
    type: 'json',
    description: 'Who may access the view; null when everyone in the account can',
    optional: true,
  },
  created_at: {
    type: 'string',
    description: 'When it was created (ISO 8601 format)',
    optional: true,
  },
  updated_at: {
    type: 'string',
    description: 'When it was last updated (ISO 8601 format)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * A macro: a saved set of ticket changes.
 * @see https://developer.zendesk.com/api-reference/ticketing/business-rules/macros/#json-format
 */
export const MACRO_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Macro ID' },
  url: { type: 'string', description: 'API URL of the macro', optional: true },
  title: { type: 'string', description: 'Macro title', optional: true },
  raw_title: {
    type: 'string',
    description: 'Title before dynamic content is filled in',
    optional: true,
  },
  description: { type: 'string', description: 'Macro description', optional: true },
  active: { type: 'boolean', description: 'Whether the macro is active', optional: true },
  default: { type: 'boolean', description: 'Whether it is a default macro', optional: true },
  position: { type: 'number', description: 'Position of the macro', optional: true },
  actions: {
    type: 'array',
    description: 'Changes the macro makes',
    optional: true,
    items: {
      type: 'object',
      properties: {
        field: { type: 'string', description: 'Ticket field the action changes' },
        value: { type: 'json', description: 'New value' },
      },
    },
  },
  restriction: {
    type: 'json',
    description: 'Who may use the macro; null when everyone in the account can',
    optional: true,
  },
  created_at: {
    type: 'string',
    description: 'When it was created (ISO 8601 format)',
    optional: true,
  },
  updated_at: {
    type: 'string',
    description: 'When it was last updated (ISO 8601 format)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * An agent group.
 * @see https://developer.zendesk.com/api-reference/ticketing/groups/groups/#json-format
 */
export const GROUP_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Group ID' },
  url: { type: 'string', description: 'API URL of the group', optional: true },
  name: { type: 'string', description: 'Group name', optional: true },
  description: { type: 'string', description: 'Group description', optional: true },
  default: {
    type: 'boolean',
    description: 'Whether it is the default group for the account',
    optional: true,
  },
  is_public: { type: 'boolean', description: 'Whether the group is public', optional: true },
  deleted: { type: 'boolean', description: 'Whether the group is deleted', optional: true },
  created_at: {
    type: 'string',
    description: 'When it was created (ISO 8601 format)',
    optional: true,
  },
  updated_at: {
    type: 'string',
    description: 'When it was last updated (ISO 8601 format)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * A system or custom ticket field.
 * @see https://developer.zendesk.com/api-reference/ticketing/tickets/ticket_fields/#json-format
 */
export const TICKET_FIELD_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Ticket field ID, used as the key in custom fields' },
  url: { type: 'string', description: 'API URL of the ticket field', optional: true },
  type: { type: 'string', description: 'System or custom field type', optional: true },
  title: { type: 'string', description: 'Field title', optional: true },
  description: { type: 'string', description: 'Field description shown to users', optional: true },
  agent_description: {
    type: 'string',
    description: 'Field description only agents see',
    optional: true,
  },
  active: { type: 'boolean', description: 'Whether the field is available', optional: true },
  required: {
    type: 'boolean',
    description: 'Whether agents must fill the field to solve a ticket',
    optional: true,
  },
  removable: {
    type: 'boolean',
    description: 'Whether the field can be removed; false for system fields every ticket has',
    optional: true,
  },
  position: { type: 'number', description: 'Position of the field on a ticket', optional: true },
  regexp_for_validation: {
    type: 'string',
    description: 'Validation pattern of a regexp field',
    optional: true,
  },
  tag: { type: 'string', description: 'Tag a checkbox field adds when selected', optional: true },
  custom_field_options: {
    type: 'array',
    description: 'Options of a custom dropdown field',
    optional: true,
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Option label' },
        value: { type: 'string', description: 'Value to set on a ticket' },
      },
    },
  },
  system_field_options: {
    type: 'array',
    description: 'Options of a system field',
    optional: true,
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Option label' },
        value: { type: 'string', description: 'Value to set on a ticket' },
      },
    },
  },
  created_at: {
    type: 'string',
    description: 'When it was created (ISO 8601 format)',
    optional: true,
  },
  updated_at: {
    type: 'string',
    description: 'When it was last updated (ISO 8601 format)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * A Help Center article without its body.
 * @see https://developer.zendesk.com/api-reference/help_center/help-center-api/articles/#json-format
 */
export const ARTICLE_SUMMARY_OUTPUT_PROPERTIES = {
  id: { type: 'number', description: 'Article ID' },
  url: { type: 'string', description: 'API URL of the article', optional: true },
  html_url: { type: 'string', description: 'URL of the article in Help Center', optional: true },
  title: { type: 'string', description: 'Article title', optional: true },
  locale: { type: 'string', description: 'Locale the article is shown in', optional: true },
  source_locale: { type: 'string', description: 'Source locale of the article', optional: true },
  author_id: { type: 'number', description: 'User ID of the author', optional: true },
  section_id: { type: 'number', description: 'Section ID', optional: true },
  draft: { type: 'boolean', description: 'Whether the article is a draft', optional: true },
  promoted: { type: 'boolean', description: 'Whether the article is promoted', optional: true },
  label_names: {
    type: 'array',
    description: 'Labels on the article',
    optional: true,
    items: { type: 'string', description: 'Label name' },
  },
  user_segment_id: {
    type: 'number',
    description: 'User segment that can see the article; null when everyone can',
    optional: true,
  },
  permission_group_id: {
    type: 'number',
    description: 'Permission group that can edit the article',
    optional: true,
  },
  vote_sum: { type: 'number', description: 'Upvotes minus downvotes', optional: true },
  vote_count: { type: 'number', description: 'Total votes', optional: true },
  created_at: {
    type: 'string',
    description: 'When it was created (ISO 8601 format)',
    optional: true,
  },
  updated_at: {
    type: 'string',
    description: 'When it was last updated (ISO 8601 format)',
    optional: true,
  },
  edited_at: {
    type: 'string',
    description: 'When the article was last edited (ISO 8601 format)',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>
