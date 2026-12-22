import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import { getBambooHROrigin } from '@/lib/oauth/bamboohr'
import type {
  BambooHRApplication,
  BambooHRAuthParams,
  BambooHRPagination,
  BambooHRTimeOffRequest,
  BambooHRTimeOffRequestComment,
} from '@/tools/bamboohr/types'
import { readJsonObject } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'

/** The `tools/error-extractors` entry that reads BambooHR's error bodies. */
export const BAMBOOHR_ERROR_EXTRACTOR = 'bamboohr-errors'

/** Hidden params the executor fills from the selected BambooHR credential. */
export const BAMBOOHR_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'OAuth access token or API key of the selected BambooHR credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Company domain bound to the selected BambooHR credential',
  },
} as const satisfies ToolConfig['params']

/**
 * `domain` picks the host the token is sent to, and `credentialType` how it is sent, so only the
 * credential may supply them.
 */
export const BAMBOOHR_OAUTH = {
  required: true,
  provider: 'bamboohr',
  authoritativeParams: ['domain', 'credentialType'],
} as const

/** BambooHR answers 429 with `Retry-After` when throttled. Only reads are sent again. */
export const BAMBOOHR_READ_RETRY: ToolRetryConfig = {
  enabled: true,
  maxRetries: 2,
  initialDelayMs: 1000,
  maxDelayMs: 10_000,
  retryIdempotentOnly: true,
}

export const BAMBOOHR_PAGINATION_OUTPUT = {
  type: 'object',
  description: 'Page position',
  properties: {
    page: { type: 'number', description: 'Current page', nullable: true },
    totalPages: { type: 'number', description: 'Number of pages', nullable: true },
    totalItems: { type: 'number', description: 'Number of items', nullable: true },
  },
} as const satisfies OutputProperty

/** Builds a URL on the credential's own company account. */
export function bambooHRUrl(
  params: Pick<BambooHRAuthParams, 'domain'>,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  const url = new URL(path, getBambooHROrigin(params.domain))
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/**
 * The Authorization header for a BambooHR credential. An API key (a saved service account) signs
 * in with HTTP Basic, the key as the username and any password; an OAuth access token is a bearer
 * token. Both are sent to the same company host.
 * https://documentation.bamboohr.com/docs/getting-started
 */
export function bambooHRAuthorization(
  params: Pick<BambooHRAuthParams, 'accessToken' | 'credentialType'>
): string {
  return params.credentialType === 'service_account'
    ? `Basic ${Buffer.from(`${params.accessToken}:x`).toString('base64')}`
    : `Bearer ${params.accessToken}`
}

/** Several endpoints answer in XML unless JSON is asked for. */
export function bambooHRHeaders(
  params: Pick<BambooHRAuthParams, 'accessToken' | 'credentialType'>
): Record<string, string> {
  return { Authorization: bambooHRAuthorization(params), Accept: 'application/json' }
}

export function bambooHRJsonHeaders(
  params: Pick<BambooHRAuthParams, 'accessToken' | 'credentialType'>
): Record<string, string> {
  return { ...bambooHRHeaders(params), 'Content-Type': 'application/json' }
}

/**
 * Validates a numeric BambooHR id. Beyond keeping the value inside its path segment, this refuses
 * the `all` BambooHR accepts for an employee, which would return every employee's rows at once.
 */
export function bambooHRId(value: string | number, label: string): string {
  const id = String(value ?? '').trim()
  if (!/^\d+$/.test(id)) throw new Error(`${label} must be a BambooHR ID, which is a number`)
  return id
}

/** Reads a list of names from an array, a JSON array, or comma-separated text. */
export function parseBambooHRNames(value: unknown): string[] {
  return toArray(readListEntries(value, 'Fields must be a comma-separated list or a JSON array'))
    .map((item) => String(item).trim())
    .filter(Boolean)
}

/** Reads a JSON object from an object or JSON text. Blank input is an empty object. */
export function parseBambooHRObject(value: unknown, label: string): Record<string, unknown> {
  return readJsonObject(value, `${label} must be a JSON object`) ?? {}
}

/** Reads the fields a write sends, which must name at least one. */
export function parseBambooHRValues(value: unknown, label: string): Record<string, unknown> {
  const values = parseBambooHRObject(value, label)
  if (Object.keys(values).length === 0) throw new Error(`${label} must set at least one field`)
  return values
}

/** Reads a time off request's `dailyAmounts`, which may arrive as JSON text. Blank is none. */
export function parseBambooHRDailyAmounts(value: unknown): unknown[] | undefined {
  const message = 'Daily Amounts must be a JSON array'
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && !value.trim()) return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(message)
    }
  }
  if (!Array.isArray(parsed)) throw new Error(message)
  return parsed
}

/** Fields that belong to the employment status table. BambooHR ignores them on the record itself. */
const STATUS_TABLE_FIELDS = ['terminationDate', 'employmentType']

/** Refuses fields BambooHR would silently drop, so a termination is never reported as saved. */
export function assertBambooHRRecordFields(values: Record<string, unknown>): void {
  const ignored = STATUS_TABLE_FIELDS.filter((field) => Object.hasOwn(values, field))
  if (ignored.length > 0) {
    throw new Error(
      `BambooHR ignores ${ignored.join(' and ')} on the employee record. Add a row to the employmentStatus table instead.`
    )
  }
}

/** An id BambooHR sends as a string on some endpoints and a number on others. */
export function bambooHRIdOrNull(value: unknown): string | null {
  return typeof value === 'number' ? String(value) : toStringOrNull(value)
}

/** The `pagination` object of reports and dataset fields. */
export function mapBambooHRPagination(value: unknown): BambooHRPagination {
  const pagination = toRecord(value)
  return {
    page: toNumberOrNull(pagination.current_page),
    totalPages: toNumberOrNull(pagination.total_pages),
    totalItems: toNumberOrNull(pagination.total_records),
  }
}

/**
 * Table columns returned when none are named. Other tables return only `date`, since their
 * columns can hold pay, identity documents, or health data.
 */
const TABLE_DEFAULT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  jobInfo: ['date', 'location', 'department', 'division', 'jobTitle', 'reportsTo'],
  employmentStatus: ['date', 'employmentStatus'],
}

/** Keeps only the named fields of a record, after the identifiers in `keep`. */
export function pickBambooHRFields(
  record: Record<string, unknown>,
  fields: readonly string[],
  keep: readonly string[] = []
): Record<string, unknown> {
  return Object.fromEntries(
    [...keep, ...fields]
      .filter((field) => Object.hasOwn(record, field))
      .map((field) => [field, record[field]])
  )
}

/** The fields to return: those named, or the default when none are. */
export function bambooHRRequestedFields(value: unknown, fallback: readonly string[]): string[] {
  const named = parseBambooHRNames(value)
  return named.length > 0 ? named : [...fallback]
}

/** Projects table rows onto the columns asked for, keeping the row and employee IDs. */
export function pickTableRow(params: { table?: string; fields?: string } | undefined) {
  const table = params?.table?.trim() ?? ''
  const fields = bambooHRRequestedFields(
    params?.fields,
    Object.hasOwn(TABLE_DEFAULT_FIELDS, table) ? TABLE_DEFAULT_FIELDS[table] : ['date']
  )
  return (row: unknown) => pickBambooHRFields(toRecord(row), fields, ['id', 'employeeId'])
}

export const BAMBOOHR_TIME_OFF_REQUEST_OUTPUT = {
  type: 'object',
  description: 'Time off request',
  properties: {
    id: { type: 'string', description: 'Time off request ID', nullable: true },
    employeeId: { type: 'string', description: 'Internal employee ID', nullable: true },
    categoryId: { type: 'string', description: 'Time off category ID', nullable: true },
    startDate: { type: 'string', description: 'First day (YYYY-MM-DD)', nullable: true },
    endDate: { type: 'string', description: 'Last day (YYYY-MM-DD)', nullable: true },
    amount: { type: 'number', description: 'Amount requested', nullable: true },
    unit: { type: 'string', description: 'HOURS or DAYS', nullable: true },
    status: {
      type: 'string',
      description: 'REQUESTED, APPROVED, DENIED, or CANCELED',
      nullable: true,
    },
    requestedAt: { type: 'string', description: 'When it was requested', nullable: true },
    statusUpdatedAt: {
      type: 'string',
      description: 'When its status last changed',
      nullable: true,
    },
    employeeNote: {
      type: 'string',
      description: "The requester's note; only when notes are included",
      nullable: true,
      optional: true,
    },
    managerNote: {
      type: 'string',
      description: "The approver's note; only when notes are included",
      nullable: true,
      optional: true,
    },
  },
} as const satisfies OutputProperty

/** Maps a time off request. Notes are left out unless asked for: they can explain sick leave. */
export function mapBambooHRTimeOffRequest(
  value: unknown,
  includeNotes = false
): BambooHRTimeOffRequest {
  const request = toRecord(value)
  return {
    id: bambooHRIdOrNull(request.id),
    employeeId: bambooHRIdOrNull(request.employeeId),
    categoryId: bambooHRIdOrNull(request.categoryId),
    startDate: toStringOrNull(request.startDate),
    endDate: toStringOrNull(request.endDate),
    amount: toNumberOrNull(request.amount),
    unit: toStringOrNull(request.unit),
    status: toStringOrNull(request.status),
    requestedAt: toStringOrNull(request.requestedAt),
    statusUpdatedAt: toStringOrNull(request.statusUpdatedAt),
    ...(includeNotes
      ? {
          employeeNote: toStringOrNull(request.employeeNote),
          managerNote: toStringOrNull(request.managerNote),
        }
      : {}),
  }
}

export const BAMBOOHR_TIME_OFF_REQUEST_COMMENT_OUTPUT = {
  type: 'object',
  description: 'Comment on a time off request',
  properties: {
    id: { type: 'string', description: 'Comment ID', nullable: true },
    employeeId: {
      type: 'string',
      description: 'Internal ID of the employee who wrote it; null for a system account',
      nullable: true,
    },
    comment: { type: 'string', description: 'Comment text', nullable: true },
    createdAt: { type: 'string', description: 'When it was written', nullable: true },
  },
} as const satisfies OutputProperty

export function mapBambooHRTimeOffRequestComment(value: unknown): BambooHRTimeOffRequestComment {
  const comment = toRecord(value)
  return {
    id: bambooHRIdOrNull(comment.id),
    employeeId: bambooHRIdOrNull(comment.employeeId),
    comment: toStringOrNull(comment.comment),
    createdAt: toStringOrNull(comment.createdAt),
  }
}

/** The camelCase page `meta` of newer endpoints. */
export function mapBambooHRPageMeta(value: unknown): BambooHRPagination {
  const meta = toRecord(value)
  return {
    page: toNumberOrNull(meta.page),
    totalPages: toNumberOrNull(meta.totalPages),
    totalItems: toNumberOrNull(meta.totalItems),
  }
}

/** Maps the application fields shared by the list and the single read. */
export function mapBambooHRApplication(value: unknown): BambooHRApplication {
  const application = toRecord(value)
  const status = toRecord(application.status)
  const job = toRecord(application.job)
  const applicant = toRecord(application.applicant)
  return {
    id: bambooHRIdOrNull(application.id),
    appliedDate: toStringOrNull(application.appliedDate),
    statusId: bambooHRIdOrNull(status.id),
    status: toStringOrNull(status.label),
    rating: toNumberOrNull(application.rating),
    jobId: bambooHRIdOrNull(job.id),
    jobTitle: toStringOrNull(toRecord(job.title).label),
    applicantId: bambooHRIdOrNull(applicant.id),
    firstName: toStringOrNull(applicant.firstName),
    lastName: toStringOrNull(applicant.lastName),
    email: toStringOrNull(applicant.email),
    source: toStringOrNull(applicant.source),
  }
}
