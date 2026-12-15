import { isRecordLike } from '@sim/utils/object'
import { parseRetryAfter } from '@sim/utils/retry'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  isPayloadSizeLimitError,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import { QualysOperationError } from '@/lib/internal/qualys/errors'
import { parseQualysXml, xmlPath, xmlText } from '@/lib/internal/qualys/xml'
import { findQualysPlatform } from '@/tools/qualys/platforms'

/**
 * Largest response body read from Qualys. The `/api/` XML replies are parsed into a tree several
 * times their size, so a reply past this asks the caller for a smaller page instead.
 */
const MAX_QUALYS_RESPONSE_BYTES = 8 * 1024 * 1024
const MAX_ERROR_MESSAGE_LENGTH = 300

/** Which Qualys host answers a call: the gateway (PM, CSAM) or the API server (`/api/` VMDR). */
type QualysHost = 'gateway' | 'api'

/** The family a call belongs to, used to explain a refusal in that family's own terms. */
type QualysService = 'pm' | 'vmdr' | 'csam'

export interface QualysCredential {
  accessToken: string
  /** The platform id the saved credential stored, such as `us1`. */
  domain: string
}

export interface QualysRequest {
  service: QualysService
  host: QualysHost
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
  const host = request.host === 'api' ? platform.apiServer : platform.gateway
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
  if (request.host === 'api') headers['X-Requested-With'] = 'Sim'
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

function headerSeconds(response: Response, name: string): number | undefined {
  const raw = response.headers.get(name)
  if (raw === null) return undefined
  const value = Number(raw.trim())
  return Number.isFinite(value) && value >= 0 ? Math.ceil(value) : undefined
}

/**
 * Seconds until the limit lifts: Qualys's own `X-RateLimit-ToWait-Sec`, else a standard
 * `Retry-After`.
 */
function retryAfterSeconds(response: Response): number | undefined {
  const toWait = headerSeconds(response, 'x-ratelimit-towait-sec')
  if (toWait !== undefined) return toWait
  const retryAfterMs = parseRetryAfter(
    response.headers.get('retry-after'),
    Number.POSITIVE_INFINITY
  )
  return retryAfterMs === null ? undefined : Math.ceil(retryAfterMs / 1000)
}

/** The provider's own message: `SIMPLE_RETURN` text for `/api/`, a message field for JSON. */
function providerMessage(body: string): { message?: string; code?: string } {
  const trimmed = body.trim()
  if (trimmed.startsWith('<')) {
    try {
      const response = xmlPath(parseQualysXml(trimmed), 'RESPONSE')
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
    for (const key of ['message', 'errorMessage', 'error']) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim()) return { message: value.trim() }
    }
  } catch {}
  return {}
}

/** What a refusal means for the family, in the terms of the Qualys user setup it depends on. */
function refusalHint(status: number, service: QualysService): string {
  if (status === 401) return 'Qualys did not accept the credential. Check it in Sim and reconnect.'
  if (status !== 403) return ''
  switch (service) {
    case 'pm':
      return 'The Qualys user needs the PM.API.ACCESS permission and a Patch Management license.'
    case 'csam':
      return 'The Qualys user needs "App API Enabled" in CSAM and the Asset Inventory module.'
    case 'vmdr':
      return 'The Qualys user needs API access to this module; some APIs, such as the KnowledgeBase, must be enabled for the subscription by Qualys Support.'
  }
}

/**
 * Throws a {@link QualysOperationError} for a failed response. A rate or concurrency limit
 * (429, or 409 with Qualys's limit codes 1960 and 1965 or its wait header) becomes 429 with
 * the wait, since Qualys documents 409 for `/api/` limits and no status for the gateway's.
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
    (response.status === 409 &&
      (code === '1960' || code === '1965' || wait !== undefined || service !== 'vmdr'))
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
