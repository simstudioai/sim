import { toRecord } from '@sim/utils/object'
import type {
  FreshserviceAgentFields,
  FreshserviceAuthParams,
  FreshserviceTicketFields,
} from '@/tools/freshservice/types'
import {
  FRESHWORKS_ERROR_EXTRACTOR,
  FRESHWORKS_REDIRECT_POLICY,
  FRESHWORKS_RETRY,
  freshworksArray,
  freshworksBasicHeaders,
  freshworksBody,
  freshworksList,
  freshworksNumericId,
  freshworksObject,
  freshworksUrl,
  freshworksWholeNumber,
  withJsonContentType,
} from '@/tools/shared/freshworks'
import type { OutputProperty, ToolConfig } from '@/tools/types'

export const FRESHSERVICE_ERROR_EXTRACTOR = FRESHWORKS_ERROR_EXTRACTOR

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
  return freshworksUrl(`https://${normalizeFreshserviceDomain(domain)}/api/v2`, path, query)
}

/** Freshservice takes the API key as the Basic username; the password is ignored. */
export const freshserviceHeaders = freshworksBasicHeaders

function freshserviceJsonHeaders(params: FreshserviceAuthParams) {
  return withJsonContentType(freshserviceHeaders(params))
}

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const FRESHSERVICE_READ = {
  method: 'GET',
  headers: freshserviceHeaders,
  redirectPolicy: () => FRESHWORKS_REDIRECT_POLICY,
  retry: FRESHWORKS_RETRY,
} as const

/** Headers and redirect handling of a tool that sends a JSON body. Writes are never retried. */
export const FRESHSERVICE_WRITE = {
  headers: freshserviceJsonHeaders,
  redirectPolicy: () => FRESHWORKS_REDIRECT_POLICY,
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

export const freshserviceNumber = freshworksWholeNumber

/** Freshservice records time spent as hours and minutes, such as 03:00. */
function freshserviceTimeSpent(value: unknown): string {
  const text = String(value ?? '').trim()
  if (!/^\d{1,4}:[0-5]\d$/.test(text)) {
    throw new Error('timeSpent must be hours and minutes, such as 01:30')
  }
  return text
}

/**
 * The time spent to send with a timer setting: Freshservice refuses it while a timer runs and,
 * on a new entry, requires it when no timer is started.
 */
export function freshserviceTimerTimeSpent(
  value: unknown,
  timerRunning: boolean | undefined,
  isNew: boolean
): string | undefined {
  const given = String(value ?? '').trim() !== ''
  if (timerRunning === true) {
    if (given) throw new Error('timeSpent cannot be set while timerRunning is true')
    return undefined
  }
  if (!given) {
    if (isNew) throw new Error('timeSpent is required unless timerRunning is true')
    return undefined
  }
  return freshserviceTimeSpent(value)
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

export const freshserviceObject = freshworksObject

export const freshserviceArray = freshworksArray

/** A list given as an array, a JSON array, or comma-separated text. */
export const freshserviceList = freshworksList

export function freshserviceIds(value: unknown, name: string): number[] | undefined {
  return freshserviceList(value, name)?.map((entry) =>
    freshworksNumericId(freshserviceId(entry, name), name)
  )
}

/** The `data` of a custom object record, which must name at least one field. */
export function freshserviceRecordData(value: unknown): Record<string, unknown> {
  const data = freshserviceObject(value, 'recordData')
  if (!data || Object.keys(data).length === 0) throw new Error('recordData is required')
  return data
}

/** Freshservice refuses a phone number sent as a number, which a resolved reference can be. */
export function freshservicePhone(value: unknown): string | undefined {
  const text = String(value ?? '').trim()
  return text || undefined
}

/** Drops fields that were left empty: Freshservice rejects a body with fields it does not expect. */
export const freshserviceBody = freshworksBody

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

/** The body of Create and Update Agent; lists sent on update replace the agent's current ones. */
export function freshserviceAgentBody(params: FreshserviceAgentFields): Record<string, unknown> {
  return freshserviceBody({
    first_name: params.firstName,
    last_name: params.lastName,
    email: params.email?.trim(),
    occasional: params.occasional,
    job_title: params.jobTitle,
    work_phone_number: freshservicePhone(params.workPhone),
    mobile_phone_number: freshservicePhone(params.mobilePhone),
    department_ids: freshserviceIds(params.departmentIds, 'departmentIds'),
    can_see_all_tickets_from_associated_departments: params.canSeeDepartmentTickets,
    reporting_manager_id: freshserviceNumber(params.reportingManagerId, 'reportingManagerId'),
    location_id: freshserviceNumber(params.locationId, 'locationId'),
    time_zone: params.timeZone,
    time_format: params.timeFormat,
    language: params.language,
    address: params.address,
    background_information: params.backgroundInformation,
    signature: params.signature,
    external_id: params.externalId,
    member_of: freshserviceIds(params.memberOf, 'memberOf'),
    observer_of: freshserviceIds(params.observerOf, 'observerOf'),
    roles: freshserviceArray(params.roles, 'roles'),
    workspace_ids: freshserviceIds(params.workspaceIds, 'workspaceIds'),
    custom_fields: freshserviceObject(params.customFields, 'customFields'),
  })
}

/** Who uses an asset: Freshservice refuses a body naming them by both ID and email. */
export function freshserviceAssetUser(params: { userId?: number; userEmail?: string }) {
  const userId = freshserviceNumber(params.userId, 'userId')
  const userEmail = params.userEmail?.trim() || undefined
  if (userId !== undefined && userEmail) {
    throw new Error('Provide userId or userEmail, not both')
  }
  return { user_id: userId, user_email: userEmail }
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
