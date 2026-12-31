import { isRecordLike } from '@sim/utils/object'
import { parseRetryAfter } from '@sim/utils/retry'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  isPayloadSizeLimitError,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import { QualysOperationError } from '@/lib/internal/qualys/errors'
import { parseQualysXml, xmlChild, xmlText } from '@/lib/internal/qualys/xml'
import { findQualysPlatform } from '@/tools/qualys/platforms'

/**
 * Largest response body read from Qualys. The `/api/` XML replies are parsed into a tree several
 * times their size, so a reply past this asks the caller for a smaller page instead.
 */
const MAX_QUALYS_RESPONSE_BYTES = 8 * 1024 * 1024
export const MAX_ERROR_MESSAGE_LENGTH = 300

/**
 * The family a call belongs to. VMDR calls go to the platform's API server and PM and CSAM calls
 * to its gateway; a refusal is explained in the family's own terms.
 */
type QualysService = 'pm' | 'vmdr' | 'csam'

export interface QualysCredential {
  accessToken: string
  /** The platform id the saved credential stored, such as `us1`. */
  domain: string
}

export interface QualysRequest {
  service: QualysService
  method: 'GET' | 'POST'
  path: string
  query?: Readonly<Record<string, string | number | boolean | undefined>>
  json?: unknown
  accept: 'application/json' | 'application/xml' | '*/*'
}

/** The request URL on the platform the credential names; any other platform value is refused. */
function buildQualysUrl(credential: QualysCredential, request: QualysRequest): string {
  const platform = findQualysPlatform(credential.domain)
  if (!platform)
    throw new QualysOperationError(400, 'The Qualys credential names an unknown platform')
  const host = request.service === 'vmdr' ? platform.apiServer : platform.gateway
  const url = new URL(`https://${host}${request.path}`)
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/**
 * Sends one Qualys call with the saved credential's token. `/api/` calls also carry
 * `X-Requested-With`, which Qualys requires there as a cross-site request forgery guard. A redirect
 * is refused so the token reaches no other host.
 */
export async function sendQualysRequest(
  credential: QualysCredential,
  request: QualysRequest,
  signal?: AbortSignal
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: request.accept,
    Authorization: `Bearer ${credential.accessToken}`,
  }
  if (request.service === 'vmdr') headers['X-Requested-With'] = 'Sim'
  if (request.json !== undefined) headers['Content-Type'] = 'application/json'
  const response = await outboundFetch(buildQualysUrl(credential, request), {
    method: request.method,
    headers,
    body: request.json === undefined ? undefined : JSON.stringify(request.json),
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (!response.ok) await throwForQualysResponse(response, request.service, signal)
  return response
}

/** Reads a successful response's body as text within {@link MAX_QUALYS_RESPONSE_BYTES}. */
export async function readQualysText(response: Response, signal?: AbortSignal): Promise<string> {
  try {
    return await readResponseTextWithLimit(response, {
      maxBytes: MAX_QUALYS_RESPONSE_BYTES,
      label: 'Qualys response',
      signal,
    })
  } catch (error) {
    signal?.throwIfAborted()
    if (isPayloadSizeLimitError(error)) {
      throw new QualysOperationError(
        502,
        'The Qualys response is larger than Sim reads in one call. Ask for a smaller page.'
      )
    }
    throw error
  }
}

/** Reads a successful JSON response. An empty body reads as `null`. */
export async function readQualysJson(response: Response, signal?: AbortSignal): Promise<unknown> {
  const text = await readQualysText(response, signal)
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new QualysOperationError(502, 'Qualys returned a response that is not JSON')
  }
}

/**
 * Seconds until the limit lifts: Qualys's own `X-RateLimit-ToWait-Sec`, else a standard
 * `Retry-After`.
 */
function retryAfterSeconds(response: Response): number | undefined {
  for (const header of ['x-ratelimit-towait-sec', 'retry-after']) {
    const waitMs = parseRetryAfter(response.headers.get(header), Number.POSITIVE_INFINITY)
    if (waitMs !== null) return Math.ceil(waitMs / 1000)
  }
  return undefined
}

/**
 * The provider's own message and code: `SIMPLE_RETURN` for `/api/`, and for the gateway the
 * `_error` envelope Patch Management documents or a top-level message field.
 */
function providerMessage(body: string): { message?: string; code?: string } {
  const trimmed = body.trim()
  if (trimmed.startsWith('<')) {
    try {
      const response = xmlChild(parseQualysXml(trimmed), 'RESPONSE')
      return {
        message: xmlText(response, 'TEXT') ?? undefined,
        code: xmlText(response, 'CODE') ?? undefined,
      }
    } catch {
      return {}
    }
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!isRecordLike(parsed)) return {}
    const error = isRecordLike(parsed._error) ? parsed._error : parsed
    const code = typeof error.errorCode === 'string' ? error.errorCode : undefined
    for (const key of ['message', 'errorMessage', 'error']) {
      const value = error[key]
      if (typeof value === 'string' && value.trim()) return { message: value.trim(), code }
    }
    return { code }
  } catch {}
  return {}
}

/**
 * Qualys documents Bearer access to the `/api/` (VMDR) endpoints only for API-client tokens, while
 * a username-and-password token works for Patch Management and asset inventory, so a VMDR refusal
 * names that before anything else.
 */
const VMDR_TOKEN_REFUSED =
  'Qualys rejected the token for vulnerability and host reads. If this credential uses a username and password, reconnect it with a Qualys API client: these APIs document Bearer access only for API-client tokens, and username-and-password credentials work only for Patch Management and asset inventory.'

/** What a refusal means for the family, in the terms of the Qualys user setup it depends on. */
function refusalHint(status: number, service: QualysService): string {
  if (service === 'vmdr' && status === 401) return VMDR_TOKEN_REFUSED
  if (status === 401) return 'Qualys did not accept the credential. Check it in Sim and reconnect.'
  if (status !== 403) return ''
  switch (service) {
    case 'pm':
      return 'The Qualys user needs the PM.API.ACCESS permission and a Patch Management license.'
    case 'csam':
      return 'The Qualys user needs "App API Enabled" in CSAM and the Asset Inventory module.'
    case 'vmdr':
      return `${VMDR_TOKEN_REFUSED} With an API client, the Qualys user needs API access to this module; some APIs, such as the KnowledgeBase, must be enabled for the subscription by Qualys Support.`
  }
}

/**
 * Throws a {@link QualysOperationError} for a failed response. A rate or concurrency limit
 * becomes 429 with the wait: a 429, Qualys's limit codes 1960 and 1965 (documented as 409 and,
 * once, as 400), or a 409 that names a wait. Qualys documents no status for the gateway's
 * limits, so any other 409 stays a request error with Qualys's code and text.
 */
async function throwForQualysResponse(
  response: Response,
  service: QualysService,
  signal?: AbortSignal
): Promise<never> {
  let body = ''
  try {
    body = await readResponseTextWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'Qualys error response',
      signal,
    })
  } catch {
    signal?.throwIfAborted()
  }
  const { message, code } = providerMessage(body)
  const wait = retryAfterSeconds(response)
  const limited =
    response.status === 429 ||
    code === '1960' ||
    code === '1965' ||
    (response.status === 409 && wait !== undefined && wait > 0)
  if (limited) {
    const concurrency = code === '1960'
    throw new QualysOperationError(
      429,
      concurrency
        ? 'Too many Qualys API calls are running at once for this subscription. Retry when they finish.'
        : `Qualys rate limit reached for this subscription.${wait === undefined ? '' : ` Retry in ${wait} seconds.`}`,
      wait
    )
  }
  const hint = refusalHint(response.status, service)
  const detail = message ? message.slice(0, MAX_ERROR_MESSAGE_LENGTH) : ''
  throw new QualysOperationError(
    response.status,
    [
      `Qualys request failed (HTTP ${response.status}${code ? `, code ${code}` : ''}).`,
      detail,
      hint,
    ]
      .filter(Boolean)
      .join(' ')
  )
}
