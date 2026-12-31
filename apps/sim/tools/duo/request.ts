import crypto from 'crypto'
import { compareStrings } from '@sim/utils/string'
import type { DuoAuthParams } from '@/tools/duo/types'
import { duoFields } from '@/tools/duo/utils'
import type { ToolConfig } from '@/tools/types'

/** API hosts Duo serves customers from: commercial, Federal Moderate, and Federal High. */
const DUO_API_HOST = /^api-[a-z0-9-]+\.(?:duosecurity\.com|duofederal\.com|duofederalhigh\.cisco)$/

/**
 * Normalizes a Duo API hostname, refusing anything that is not one of Duo's own API hosts so a
 * signed request can never leave for another server.
 */
export function normalizeDuoHost(value: string | undefined): string {
  const host = (value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
  if (!DUO_API_HOST.test(host)) {
    throw new Error('Duo API hostname must look like api-xxxxxxxx.duosecurity.com')
  }
  return host
}

type DuoMethod = 'GET' | 'POST' | 'DELETE'

/** One Duo call: ids in `path` are already encoded, and blank values are left out of the request. */
export interface DuoCall {
  path: string
  query?: Record<string, string | number | readonly string[] | null | undefined>
  body?: Record<string, unknown>
}

interface DuoSigningInput {
  method: DuoMethod
  host: string
  path: string
  /** The query string exactly as it is sent. */
  queryString: string
  /** The body exactly as it is sent, or `''` when there is none. */
  body: string
  integrationKey: string
  secretKey: string
  date: string
}

const DUO_DATE_HEADER = 'X-Duo-Date'

function sha512Hex(value: string): string {
  return crypto.createHash('sha512').update(value, 'utf8').digest('hex')
}

/** Percent-encodes everything outside RFC 3986's unreserved set, as Duo's canonical form requires. */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

function duoQueryString(query: DuoCall['query'] = {}): string {
  return Object.entries(duoFields(query))
    .flatMap(([key, value]) =>
      [value].flat().map((item) => [encodeRfc3986(key), encodeRfc3986(String(item))])
    )
    .sort(([a, x], [b, y]) => compareStrings(a, b) || compareStrings(x, y))
    .map(([key, value]) => `${key}=${value}`)
    .join('&')
}

/**
 * Duo's version 5 signature: HMAC-SHA512 over the date, method, host, path, query, body hash, and
 * hash of the `X-Duo-*` headers. The date travels in `X-Duo-Date`, which an HTTP layer never
 * rewrites, so it is the one signed header.
 */
export function signDuoRequest(input: DuoSigningInput): Record<string, string> {
  const canonical = [
    input.date,
    input.method,
    input.host,
    input.path,
    input.queryString,
    sha512Hex(input.body),
    sha512Hex(`${DUO_DATE_HEADER.toLowerCase()}\0${input.date}`),
  ].join('\n')
  const signature = crypto.createHmac('sha512', input.secretKey).update(canonical).digest('hex')
  const credentials = Buffer.from(`${input.integrationKey}:${signature}`).toString('base64')
  return { Authorization: `Basic ${credentials}`, [DUO_DATE_HEADER]: input.date }
}

/** The URL, body, and signed headers of one Duo call, all built from the same bytes. */
export function prepareDuoRequest(auth: DuoAuthParams, method: DuoMethod, call: DuoCall) {
  const host = normalizeDuoHost(auth.domain)
  const queryString = duoQueryString(call.query)
  const url = new URL(`https://${host}${call.path}${queryString ? `?${queryString}` : ''}`)
  const body = method === 'POST' ? JSON.stringify(call.body ?? {}) : undefined
  return {
    url: url.toString(),
    body,
    headers: () => ({
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...signDuoRequest({
        method,
        host,
        path: url.pathname,
        queryString,
        body: body ?? '',
        integrationKey: auth.providerWorkspaceId,
        secretKey: auth.accessToken,
        date: new Date().toUTCString(),
      }),
    }),
  }
}

/**
 * A tool's `request` for one signed Duo call. `build` must be deterministic: the URL, headers, and
 * body each rebuild the call, and the signature covers all three. Only reads are retried, and not
 * those whose limit is too tight for a retry to help.
 */
export function duoRequest<P extends DuoAuthParams>(
  method: DuoMethod,
  build: (params: P) => DuoCall,
  options: { retry?: boolean } = {}
): ToolConfig<P>['request'] {
  return {
    url: (params) => prepareDuoRequest(params, method, build(params)).url,
    method,
    headers: (params) => prepareDuoRequest(params, method, build(params)).headers(),
    ...(method === 'POST'
      ? { body: (params: P) => prepareDuoRequest(params, method, build(params)).body }
      : {}),
    redirectPolicy: () => ({ mode: 'standard', sendCredentialsOnCrossOriginRedirect: false }),
    ...(method === 'GET' && options.retry !== false
      ? {
          retry: {
            enabled: true,
            maxRetries: 2,
            initialDelayMs: 1000,
            maxDelayMs: 10000,
            retryIdempotentOnly: true,
          },
        }
      : {}),
  }
}
