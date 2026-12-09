import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { truncate } from '@sim/utils/string'
import { createTimeoutAbortController } from '@/lib/core/execution-limits'
import {
  MAX_JSON_API_RESPONSE_BYTES,
  type SecureFetchResponse,
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  normalizeOracleP6BaseUrl,
  normalizeOracleP6DatabaseName,
} from '@/lib/internal/oracle-p6/destination'
import { OracleP6Error } from '@/lib/internal/oracle-p6/errors'

const logger = createLogger('OracleP6Client')

const DEFAULT_TIMEOUT_MS = 60_000
const SESSION_TIMEOUT_MS = 15_000
const SESSION_RESPONSE_MAX_BYTES = 64 * 1024
const ERROR_DETAIL_MAX_CHARS = 500

/** A saved P6 credential as the executor hands it to a tool operation. */
export interface OracleP6Connection {
  /** Base64 of `username:password`, the value P6 reads from its `authToken` header. */
  accessToken: string
  /** Web services base URL, e.g. `https://p6.example.com/p6ws`. */
  instanceUrl: string
  databaseName: string
}

interface OracleP6Request {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  /** Path under `/restapi/`, e.g. `activity` or `job/schedule`. */
  path: string
  query?: Record<string, string | undefined>
  body?: unknown
  timeoutMs?: number
}

interface PreparedConnection {
  restBase: string
  resolvedIP: string
  databaseName: string
  authToken: string
  username: string
  password: string
}

function decodeAuthToken(authToken: string): { username: string; password: string } {
  const decoded = Buffer.from(authToken, 'base64').toString('utf8')
  const separator = decoded.indexOf(':')
  if (separator <= 0) {
    throw new OracleP6Error('The Oracle P6 credential is malformed; reconnect it', 400)
  }
  return { username: decoded.slice(0, separator), password: decoded.slice(separator + 1) }
}

async function prepareConnection(
  connection: OracleP6Connection,
  signal?: AbortSignal
): Promise<PreparedConnection> {
  let baseUrl: string
  let databaseName: string
  try {
    baseUrl = normalizeOracleP6BaseUrl(connection.instanceUrl)
    databaseName = normalizeOracleP6DatabaseName(connection.databaseName)
  } catch (error) {
    throw new OracleP6Error(getErrorMessage(error, 'The Oracle P6 credential is invalid'), 400)
  }
  const validation = await validateUrlWithDNS(baseUrl, 'P6 URL', 'configuredEndpoint', {
    logDetails: false,
    signal,
  })
  signal?.throwIfAborted()
  if (!validation.isValid || !validation.resolvedIP) {
    throw new OracleP6Error('The Oracle P6 URL does not resolve to a reachable public address', 400)
  }
  return {
    restBase: `${baseUrl}/restapi`,
    resolvedIP: validation.resolvedIP,
    databaseName,
    authToken: connection.accessToken,
    ...decodeAuthToken(connection.accessToken),
  }
}

/** `maxRedirects: 0` rejects a response with Location before returning its status. */
function isRejectedRedirect(error: unknown): boolean {
  return error instanceof Error && error.message === 'Too many redirects (max: 0)'
}

/** Sends one request pinned to the validated address. Redirects are refused: every request carries a credential. */
async function send(
  prepared: PreparedConnection,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
  purpose: 'session' | 'request',
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ response: SecureFetchResponse; text: string }> {
  const deadline = createTimeoutAbortController(timeoutMs, signal)
  try {
    const response = await secureFetchWithPinnedIP(url, prepared.resolvedIP, {
      profile: 'configuredEndpoint',
      method: init.method,
      headers: init.headers,
      body: init.body,
      maxRedirects: 0,
      maxResponseBytes:
        purpose === 'session' ? SESSION_RESPONSE_MAX_BYTES : MAX_JSON_API_RESPONSE_BYTES,
      logUrlValidationDetails: false,
      signal: deadline.signal,
    })
    return { response, text: await response.text() }
  } catch (error) {
    signal?.throwIfAborted()
    if (deadline.isTimedOut()) {
      throw new OracleP6Error('Oracle P6 did not respond in time', 504)
    }
    if (isRejectedRedirect(error)) {
      throw new OracleP6Error(
        'Oracle P6 answered with a redirect. Use the final web services URL, usually ending in /p6ws.',
        400
      )
    }
    if (isPayloadSizeLimitError(error)) {
      throw new OracleP6Error(
        purpose === 'session'
          ? 'Oracle P6 sign-in returned an unexpectedly large response'
          : 'Oracle P6 returned more data than Sim accepts in one call; narrow it with Filter or fewer Fields',
        502
      )
    }
    throw new OracleP6Error('Could not reach the Oracle P6 server', 502)
  } finally {
    deadline.cleanup()
  }
}

/**
 * Signs in to the credential's database. P6 binds the database to the session, so
 * every request runs inside one. Release 21 documents the Base64 `authToken` header
 * and release 26 separate `username`/`password` headers; both are sent so either
 * release accepts the sign-in.
 */
async function signIn(prepared: PreparedConnection, signal?: AbortSignal): Promise<string> {
  const query = new URLSearchParams({ DatabaseName: prepared.databaseName })
  const { response } = await send(
    prepared,
    `${prepared.restBase}/login?${query}`,
    {
      method: 'POST',
      headers: {
        authToken: prepared.authToken,
        username: prepared.username,
        password: prepared.password,
      },
    },
    'session',
    SESSION_TIMEOUT_MS,
    signal
  )
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw new OracleP6Error(
      'Oracle P6 rejected the sign-in. Check the username, password, and database name, and that the user has web services access.',
      401
    )
  }
  if (response.status === 404) {
    throw new OracleP6Error(
      'No P6 REST API answered at this URL. Check the web services path, usually /p6ws.',
      404
    )
  }
  if (!response.ok) {
    throw new OracleP6Error(
      `Oracle P6 sign-in failed with HTTP ${response.status}`,
      response.status < 500 ? 400 : 502
    )
  }
  const cookie = response.headers
    .getSetCookie()
    .map((header) => header.split(';')[0]?.trim() ?? '')
    .filter((pair) => pair.includes('='))
    .join('; ')
  if (!cookie) {
    throw new OracleP6Error('Oracle P6 sign-in did not return a session', 502)
  }
  return cookie
}

async function signOut(prepared: PreparedConnection, cookie: string): Promise<void> {
  try {
    const { response } = await send(
      prepared,
      `${prepared.restBase}/logout`,
      { method: 'POST', headers: { Cookie: cookie } },
      'session',
      SESSION_TIMEOUT_MS
    )
    if (!response.ok) {
      logger.warn('Oracle P6 sign-out was refused', { status: response.status })
    }
  } catch (error) {
    logger.warn('Oracle P6 sign-out failed', { error: getErrorMessage(error, 'Unknown error') })
  }
}

function describeFailure(status: number, text: string): string {
  const detail = text.trim()
  const readable =
    detail && !detail.startsWith('<') ? `: ${truncate(detail, ERROR_DETAIL_MAX_CHARS)}` : ''
  return `Oracle P6 returned HTTP ${status}${readable}`
}

function failureStatus(status: number): number {
  if (status === 401 || status === 403) return 403
  if (status >= 400 && status < 500) return 400
  return 502
}

/**
 * Runs one P6 EPPM REST request in its own session: sign in to the credential's
 * database, send the request with the session cookie, then sign out. Returns the
 * parsed JSON body, or `null` for an empty one.
 */
export async function requestOracleP6(
  connection: OracleP6Connection,
  request: OracleP6Request,
  signal?: AbortSignal
): Promise<unknown> {
  const prepared = await prepareConnection(connection, signal)
  const cookie = await signIn(prepared, signal)
  try {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined) query.set(key, value)
    }
    const encodedQuery = query.toString()
    const search = encodedQuery ? `?${encodedQuery}` : ''
    const headers: Record<string, string> = { Accept: 'application/json', Cookie: cookie }
    if (request.body !== undefined) headers['Content-Type'] = 'application/json'

    const { response, text } = await send(
      prepared,
      `${prepared.restBase}/${request.path}${search}`,
      {
        method: request.method,
        headers,
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
      },
      'request',
      request.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      signal
    )
    if (!response.ok) {
      throw new OracleP6Error(
        describeFailure(response.status, text),
        failureStatus(response.status)
      )
    }
    if (!text.trim()) return null
    try {
      return JSON.parse(text)
    } catch {
      throw new OracleP6Error('Oracle P6 returned a response that is not JSON', 502)
    }
  } finally {
    // A cancelled call returns at once; its session still ends in the background.
    if (signal?.aborted) void signOut(prepared, cookie)
    else await signOut(prepared, cookie)
  }
}

/** Signs in and out once, proving the URL, database, and user are accepted. */
export async function verifyOracleP6Connection(
  connection: OracleP6Connection,
  signal?: AbortSignal
): Promise<void> {
  const prepared = await prepareConnection(connection, signal)
  const cookie = await signIn(prepared, signal)
  await signOut(prepared, cookie)
}
