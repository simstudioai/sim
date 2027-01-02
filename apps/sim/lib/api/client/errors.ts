export interface ApiClientErrorOptions {
  status: number
  message: string
  body: unknown
  rawBody?: string
  code?: string
}

export class ApiClientError extends Error {
  readonly status: number
  readonly body: unknown
  readonly rawBody?: string
  readonly code?: string

  constructor(options: ApiClientErrorOptions) {
    super(options.message)
    this.name = 'ApiClientError'
    this.status = options.status
    this.body = options.body
    this.rawBody = options.rawBody
    this.code = options.code
  }
}

export function isApiClientError(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError
}

interface AuthClientErrorLike {
  status: number
  message?: string
  code?: string
}

/**
 * A Better Auth client error as an {@link ApiClientError}, so it follows the same rules as any
 * other failed request: its message reaches people only on a 4xx, and its status reads as refused.
 */
export function authClientError(error: AuthClientErrorLike): ApiClientError {
  return new ApiClientError({
    status: error.status,
    message: error.message || `Request failed with ${error.status}`,
    body: error,
    code: error.code,
  })
}

/**
 * The HTTP status a failed read carries: its own, or one an error it wraps as `cause` carries,
 * since fetchers rename a 401 or 404 for display (`new Error('Authentication required', { cause })`)
 * and Better Auth's client rejects with a plain `{ status, message }`.
 */
function readErrorStatus(error: unknown): number | undefined {
  for (let current = error, depth = 0; current && depth < 5; depth++) {
    if (typeof current !== 'object') return undefined
    const { status, cause } = current as { status?: unknown; cause?: unknown }
    if (typeof status === 'number') return status
    current = cause
  }
  return undefined
}

interface RefusedReadOptions {
  /** Count a 401 (signed out) as refused; a widget that hides on refusal passes `false`. */
  includeSignedOut?: boolean
}

/** The server refused the read: signed out (401), forbidden (403) or gone (404). */
export function isRefusedReadError(
  error: unknown,
  { includeSignedOut = true }: RefusedReadOptions = {}
): boolean {
  const status = readErrorStatus(error)
  return (includeSignedOut && status === 401) || status === 403 || status === 404
}

interface QueryErrorState {
  isError: boolean
  error: unknown
  data: unknown
}

/**
 * A failed read that replaces the view: nothing has loaded yet, or the server refused the read,
 * so the cached data is no longer the viewer's to see. Any other refetch failure keeps the cached
 * data on screen, and the caller still renders its load error so the notice is raised.
 */
export function isBlockingQueryError(query: QueryErrorState): boolean {
  return (
    query.isError &&
    (query.data === undefined || query.data === null || isRefusedReadError(query.error))
  )
}

/**
 * The query's data for rendering: `undefined` once {@link isBlockingQueryError} says the view must
 * clear (nothing loaded, or the server refused the read), otherwise the data, cached or fresh.
 */
export function readableData<Q extends QueryErrorState>(query: Q): Q['data'] | undefined {
  return isBlockingQueryError(query) ? undefined : query.data
}

/** A real 404, or a read that succeeded with no record: the only cases that may say "not found". */
export function isNotFoundRead(query: QueryErrorState & { isSuccess: boolean }): boolean {
  return (
    (isBlockingQueryError(query) && readErrorStatus(query.error) === 404) ||
    (query.isSuccess && query.data == null)
  )
}

export interface ValidationIssue {
  /** Path of the failing field, e.g. ['updates', 'name']. */
  path: ReadonlyArray<string | number>
  /** Human-readable message — uses the schema's custom error string when set. */
  message: string
}

interface UnknownIssue {
  path?: unknown
  message?: unknown
}

function normalizeIssue(raw: unknown): ValidationIssue | null {
  if (!raw || typeof raw !== 'object') return null
  const { path, message } = raw as UnknownIssue
  if (typeof message !== 'string' || message.length === 0) return null
  if (!Array.isArray(path)) return null
  const cleanPath = path.filter(
    (segment): segment is string | number =>
      typeof segment === 'string' || typeof segment === 'number'
  )
  return { path: cleanPath, message }
}

/**
 * Pull a list of validation issues out of an unknown error. Recognises both
 * shapes the boundary produces:
 *
 * - Client-side contract validation: `requestJson` calls `schema.parse(input)`
 *   before fetch; failure throws a raw `ZodError` whose `.issues` is the array.
 * - Server-side contract validation: route returns `{ error, details: [...] }`,
 *   which `requestJson` re-throws as `ApiClientError` carrying the body.
 *
 * Returns an empty array when the error isn't a recognised validation shape so
 * callers can fall back to toast/log paths.
 */
export function extractValidationIssues(error: unknown): ValidationIssue[] {
  if (!error || typeof error !== 'object') return []

  if (isApiClientError(error)) {
    const body = error.body
    if (body && typeof body === 'object') {
      const details = (body as { details?: unknown }).details
      if (Array.isArray(details)) {
        return details.map(normalizeIssue).filter((i): i is ValidationIssue => i !== null)
      }
    }
    return []
  }

  const issues = (error as { issues?: unknown }).issues
  if (Array.isArray(issues)) {
    return issues.map(normalizeIssue).filter((i): i is ValidationIssue => i !== null)
  }
  return []
}

/**
 * Match a single issue by suffix path. `pathSuffix` lets callers ignore the
 * outer body wrapper — `findValidationIssue(err, ['name'])` matches both
 * `path: ['name']` and `path: ['updates', 'name']`.
 */
export function findValidationIssue(
  error: unknown,
  pathSuffix: ReadonlyArray<string | number>
): ValidationIssue | null {
  const issues = extractValidationIssues(error)
  for (const issue of issues) {
    if (issue.path.length < pathSuffix.length) continue
    const tail = issue.path.slice(issue.path.length - pathSuffix.length)
    if (tail.every((segment, i) => segment === pathSuffix[i])) return issue
  }
  return null
}

/** True when the error is a recognised validation failure (client or server). */
export function isValidationError(error: unknown): boolean {
  return extractValidationIssues(error).length > 0
}

/** The `message` (or `error`) string an error response body carries, if it has one. */
export function readErrorBodyMessage(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined
  const record = body as Record<string, unknown>
  const message = record.message ?? record.error
  return typeof message === 'string' && message.length > 0 ? message : undefined
}

/** Electron's wrapper around an error thrown in the desktop app's main process. */
const DESKTOP_IPC_ERROR_PREFIX = 'Error invoking remote method'

/**
 * The message to show a person for a failed request: the message a 4xx response body carries (a
 * name already taken, a limit reached) or a client-side error the code raised on purpose, and
 * `fallback` otherwise: a server fault, a dropped connection, a 4xx with no message, a request or
 * response that failed its contract, or a desktop bridge call that threw, whose text is not
 * written for people. `fallback` is the caller's own copy (`Couldn't <verb> <noun>`), or `''` when
 * the caller shows only its title.
 */
export function getUserFacingErrorMessage(error: unknown, fallback: string): string {
  if (isApiClientError(error)) {
    const isClientError = error.status >= 400 && error.status < 500
    return (isClientError && readErrorBodyMessage(error.body)) || fallback
  }
  if (error instanceof TypeError || isValidationError(error)) return fallback
  if (error instanceof Error && error.message.startsWith(DESKTOP_IPC_ERROR_PREFIX)) return fallback
  if (error instanceof Error && error.message) return error.message
  return fallback
}
