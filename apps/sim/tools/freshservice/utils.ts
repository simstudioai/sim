import { isRecordLike, toRecord } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import type { FreshserviceAuthParams, FreshserviceTicketFields } from '@/tools/freshservice/types'
import { parseJsonParam } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'

export const FRESHSERVICE_ERROR_EXTRACTOR = 'freshservice-errors'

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

/** Freshservice records time spent as hours and minutes, such as 03:00. */
export function freshserviceTimeSpent(value: unknown): string {
  const text = String(value ?? '').trim()
  if (!/^\d{1,4}:[0-5]\d$/.test(text)) {
    throw new Error('timeSpent must be hours and minutes, such as 01:30')
  }
  return text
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

/** The page size Freshservice uses when none is asked for. */
const DEFAULT_PAGE_SIZE = 30

/** The next page of a result that reports how many records match in total. */
export function freshserviceNextPageOf(
  total: unknown,
  page: unknown,
  perPage?: unknown
): number | null {
  const current = Number(page) || 1
  const size = Number(perPage) || DEFAULT_PAGE_SIZE
  return typeof total === 'number' && total > current * size ? current + 1 : null
}

/**
 * The next page of a filtered list. Freshservice does not say how it marks one: the `link` header
 * wins, then a total, and without either a full page means there may be more, up to `lastPage`.
 */
export function freshserviceFilteredNextPage(
  response: Response,
  result: { count: number; page?: number; perPage?: number; total?: unknown; lastPage?: number }
): number | null {
  const linked = freshserviceNextPage(response)
  if (linked !== null) return linked
  if (typeof result.total === 'number') {
    return freshserviceNextPageOf(result.total, result.page, result.perPage)
  }
  const current = Number(result.page) || 1
  const isFull = result.count >= (Number(result.perPage) || DEFAULT_PAGE_SIZE)
  return isFull && current < (result.lastPage ?? Number.POSITIVE_INFINITY) ? current + 1 : null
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

/** An optional filter query, in the form {@link freshserviceQuery} gives. */
export function freshserviceFilter(value: string | undefined): string | undefined {
  return value?.trim() ? freshserviceQuery(value) : undefined
}

export function freshserviceObject(
  value: unknown,
  name: string
): Record<string, unknown> | undefined {
  const parsed = parseJsonParam(value, name)
  if (parsed === undefined || parsed === null) return undefined
  if (!isRecordLike(parsed)) throw new Error(`${name} must be a JSON object`)
  return parsed
}

export function freshserviceArray(value: unknown, name: string): unknown[] | undefined {
  const parsed = parseJsonParam(value, name)
  if (parsed === undefined || parsed === null) return undefined
  if (!Array.isArray(parsed)) throw new Error(`${name} must be a JSON array`)
  return parsed
}

/**
 * A list given as an array, a JSON array, or comma-separated text.
 * @throws a message naming the param when text starting with `[` is not a JSON array
 */
export function freshserviceList(value: unknown, name: string): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const message = `${name} must be valid JSON`
  const entries = readListEntries(Array.isArray(value) ? value : String(value), message)
  if (!Array.isArray(entries)) throw new Error(message)
  return entries.map((entry) => String(entry).trim()).filter(Boolean)
}

export function freshserviceIds(value: unknown, name: string): number[] | undefined {
  return freshserviceList(value, name)?.map((entry) => Number(freshserviceId(entry, name)))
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
    cc_emails: freshserviceList(params.ccEmails, 'ccEmails'),
    tags: freshserviceList(params.tags, 'tags'),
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

/** `value` as one of `allowed`, or `fallback` when blank; anything else is refused by name. */
function oneOf<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[],
  fallback?: T
): T {
  const text = String(value ?? '').trim()
  const match = text ? allowed.find((option) => option === text) : fallback
  if (!match) throw new Error(`${name} must be one of: ${allowed.join(', ')}`)
  return match
}

interface RecordParams {
  recordType?: string
  recordId: string
}

/** Path of the tasks on a ticket (the default), problem, change or release. */
export function freshserviceTaskPath({ recordType, recordId }: RecordParams): string {
  const kinds = ['ticket', 'problem', 'change', 'release'] as const
  const kind = oneOf(recordType, 'recordType', kinds, 'ticket')
  return `/${kind}s/${freshserviceId(recordId, 'recordId')}/tasks`
}

/** Path of a record that can be sent for approval: a ticket (the default) or a change. */
export function freshserviceApprovalPath({ recordType, recordId }: RecordParams): string {
  const kind = oneOf(recordType, 'recordType', ['ticket', 'change'], 'ticket')
  return `/${kind}s/${freshserviceId(recordId, 'recordId')}`
}

/** A problem, change or release: the record types that share fields and notes. */
export function freshserviceRecordKind(value: unknown) {
  return oneOf(value, 'recordType', ['problem', 'change', 'release'])
}

export function freshserviceRecordPath({ recordType, recordId }: RecordParams): string {
  return `/${freshserviceRecordKind(recordType)}s/${freshserviceId(recordId, 'recordId')}`
}

/** An IT Asset Management collection, assets by default. */
export function freshserviceItamKind(value: unknown) {
  return oneOf(value, 'recordType', ['assets', 'devices'], 'assets')
}

/** Which employee request to work with, onboarding by default. */
export function freshserviceLifecycleKind(value: unknown) {
  return oneOf(value, 'requestType', ['onboarding', 'offboarding'], 'onboarding')
}

export function freshserviceLifecyclePath(value: unknown): string {
  return `/${freshserviceLifecycleKind(value)}_requests`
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
