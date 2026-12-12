import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, omit, toArray, toRecord } from '@sim/utils/object'
import { getBambooHROrigin } from '@/lib/oauth/bamboohr'
import type {
  BambooHRApplication,
  BambooHRAuthParams,
  BambooHREmployee,
  BambooHRPagination,
  BambooHRTimeOffRequest,
} from '@/tools/bamboohr/types'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'

/** Hidden params the executor fills from the selected BambooHR credential. */
export const BAMBOOHR_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'OAuth access token of the selected BambooHR credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Company domain bound to the selected BambooHR credential',
  },
} as const satisfies ToolConfig['params']

/** `domain` picks the host the token is sent to, so only the credential may supply it. */
export const BAMBOOHR_OAUTH = {
  required: true,
  provider: 'bamboohr',
  authoritativeParams: ['domain'],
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
  params: BambooHRAuthParams,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  const url = new URL(path, getBambooHROrigin(params.domain))
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/** Several endpoints answer in XML unless JSON is asked for. */
export function bambooHRHeaders(
  params: Pick<BambooHRAuthParams, 'accessToken'>
): Record<string, string> {
  return { Authorization: `Bearer ${params.accessToken}`, Accept: 'application/json' }
}

export function bambooHRJsonHeaders(
  params: Pick<BambooHRAuthParams, 'accessToken'>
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
  let items: unknown = value
  if (typeof value === 'string') {
    const text = value.trim()
    if (text.startsWith('[')) {
      try {
        items = JSON.parse(text)
      } catch {
        throw new Error('Fields must be a comma-separated list or a JSON array')
      }
    } else {
      items = text.split(',')
    }
  }
  return toArray(items)
    .map((item) => String(item).trim())
    .filter(Boolean)
}

/** Reads a JSON object from an object or JSON text. Blank input is an empty object. */
export function parseBambooHRObject(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined || value === null || value === '') return {}
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(`${label} must be a JSON object`)
    }
  }
  if (!isRecordLike(parsed)) throw new Error(`${label} must be a JSON object`)
  return parsed
}

/** Reads the fields a write sends, which must name at least one. */
export function parseBambooHRValues(value: unknown, label: string): Record<string, unknown> {
  const values = parseBambooHRObject(value, label)
  if (Object.keys(values).length === 0) throw new Error(`${label} must set at least one field`)
  return values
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

/** `photoUrl` is left out: BambooHR always sends it, and it opens the photo without signing in. */
const EMPLOYEE_DEFAULT_FIELDS = [
  'employeeId',
  'firstName',
  'lastName',
  'preferredName',
  'photoUrl',
  'jobTitleName',
  'status',
  '_restrictedFields',
]

/** Maps one List Employees record, keeping the fields the caller asked for apart. */
export function mapBambooHREmployee(value: unknown): BambooHREmployee {
  const employee = toRecord(value)
  return {
    employeeId: bambooHRIdOrNull(employee.employeeId),
    firstName: toStringOrNull(employee.firstName),
    lastName: toStringOrNull(employee.lastName),
    preferredName: toStringOrNull(employee.preferredName),
    jobTitleName: toStringOrNull(employee.jobTitleName),
    status: toStringOrNull(employee.status),
    fields: omit(employee, EMPLOYEE_DEFAULT_FIELDS),
    restrictedFields: toArray(employee._restrictedFields).map(String),
  }
}

/**
 * Directory fields returned when none are named: identity and work contact details, which the
 * directory publishes to every employee it is shared with. BambooHR does not document its directory
 * field ids, so the missingFields output names any of these a company does not publish.
 */
export const BAMBOOHR_DIRECTORY_DEFAULT_FIELDS = [
  'displayName',
  'firstName',
  'lastName',
  'jobTitle',
  'department',
  'division',
  'location',
  'workEmail',
  'supervisor',
]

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

/** The `pagination`-free `meta` of newer list endpoints. */
export function mapBambooHRPageMeta(value: unknown): BambooHRPagination {
  const meta = toRecord(value)
  return {
    page: toNumberOrNull(meta.page),
    totalPages: toNumberOrNull(meta.totalPages),
    totalItems: toNumberOrNull(meta.totalItems),
  }
}

/** Builds a new time off request, which takes exactly one of `amount` and `dailyAmounts`. */
export function buildBambooHRTimeOffRequestBody(params: {
  employeeId: string | number
  categoryId: string | number
  startDate: string
  endDate: string
  amount?: number
  dailyAmounts?: unknown
  employeeNote?: string
}): Record<string, unknown> {
  let dailyAmounts: unknown = params.dailyAmounts
  if (typeof dailyAmounts === 'string') {
    dailyAmounts = dailyAmounts.trim() ? JSON.parse(dailyAmounts) : undefined
  }
  const hasDaily = Array.isArray(dailyAmounts) && dailyAmounts.length > 0
  const hasAmount = params.amount !== undefined && params.amount !== null
  if (hasDaily === hasAmount) throw new Error('Give exactly one of Amount and Daily Amounts')
  return {
    employeeId: Number(bambooHRId(params.employeeId, 'Employee ID')),
    categoryId: Number(bambooHRId(params.categoryId, 'Category ID')),
    startDate: params.startDate.trim(),
    endDate: params.endDate.trim(),
    ...(hasAmount ? { amount: params.amount } : { dailyAmounts }),
    ...(params.employeeNote?.trim() ? { employeeNote: params.employeeNote.trim() } : {}),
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

/** The original name in a `Content-Disposition` header, without any path, or a generic one. */
export function bambooHRFileName(contentDisposition: string | null): string {
  const raw = contentDisposition?.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)/i)?.[1] ?? ''
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {}
  return decoded.split(/[\\/]/).pop()?.trim() || 'file'
}

/** A number BambooHR may send as a string, such as a balance of "8.00". */
export function parseBambooHRNumber(value: unknown): number | null {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null
}
