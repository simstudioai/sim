import { toNumberOrNull } from '@sim/utils/coerce'
import { toArray, toRecord } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { paypalApiOrigin } from '@/tools/paypal/environments'
import type { PaypalAuthParams, PaypalMoney } from '@/tools/paypal/types'
import { splitList } from '@/tools/shared/list'
import type { OAuthConfig, OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

export const PAYPAL_ERROR_EXTRACTOR = ErrorExtractorId.PAYPAL_ERRORS

/**
 * Every PayPal tool runs on a saved PayPal REST app. The executor fills the access token minted
 * from the app and the environment (`live` or `sandbox`) the app was saved with, so a call can
 * only reach that environment's fixed host.
 */
export const PAYPAL_OAUTH = {
  required: true,
  provider: 'paypal',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
} as const satisfies OAuthConfig

export const PAYPAL_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Access token minted from the selected PayPal credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'PayPal environment (live or sandbox) of the selected credential',
  },
} as const satisfies ToolConfig['params']

/** The optional `PayPal-Request-Id` param of a call PayPal makes idempotent with that header. */
export function paypalRequestIdParam(retentionHint?: string) {
  return {
    requestId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: `Idempotency key sent as PayPal-Request-Id. Repeating a call with the same key returns the first result instead of acting twice.${retentionHint ? ` ${retentionHint}` : ''}`,
    },
  } as const satisfies ToolConfig['params']
}

/** A request URL on the credential's environment. Blank query values are left out. */
export function paypalUrl(
  domain: string,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  const url = new URL(`${paypalApiOrigin(domain)}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/** One path segment from an ID param, refusing separators so an ID can never change the path. */
export function paypalId(value: unknown, name: string): string {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error(`${name} is required`)
  }
  return safeUrlPathSegment(String(value), name)
}

interface PaypalHeaderOptions {
  /** Sends `Prefer: return=representation`, so a write answers with the full resource. */
  representation?: boolean
  requestId?: string
}

export function paypalHeaders(
  params: Pick<PaypalAuthParams, 'accessToken'>,
  options: PaypalHeaderOptions = {}
): Record<string, string> {
  const requestId = options.requestId?.trim()
  return {
    Authorization: `Bearer ${params.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(options.representation ? { Prefer: 'return=representation' } : {}),
    ...(requestId ? { 'PayPal-Request-Id': requestId } : {}),
  }
}

const PAYPAL_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
} as const satisfies HttpRedirectPolicy

const PAYPAL_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const PAYPAL_READ = {
  method: 'GET',
  headers: (params: PaypalAuthParams) => paypalHeaders(params),
  redirectPolicy: () => PAYPAL_REDIRECT_POLICY,
  retry: PAYPAL_RETRY,
} as const

/** Redirect handling of a tool that writes. Writes are never retried by Sim. */
export const PAYPAL_WRITE = {
  redirectPolicy: () => PAYPAL_REDIRECT_POLICY,
} as const

/** The JSON body of a response, or an empty object for a 204 No Content. */
export async function readPaypalJson(response: Response): Promise<Record<string, unknown>> {
  if (response.status === 204) return {}
  const text = await response.text()
  if (!text.trim()) return {}
  return toRecord(JSON.parse(text))
}

/**
 * The declared fields of a PayPal resource, under the same snake_case names PayPal uses. A field
 * the response leaves out stays out, since PayPal omits most fields it has no value for.
 */
export function pickPaypal(
  value: unknown,
  properties: Record<string, OutputProperty>
): Record<string, unknown> {
  const source = toRecord(value)
  const picked: Record<string, unknown> = {}
  for (const name of Object.keys(properties)) {
    if (source[name] !== undefined) picked[name] = source[name]
  }
  return picked
}

export function pickPaypalList(
  value: unknown,
  properties: Record<string, OutputProperty>
): Record<string, unknown>[] {
  return toArray(value).map((entry) => pickPaypal(entry, properties))
}

/** The `href` of the first HATEOAS link with one of these `rel` values, or `null`. */
export function paypalLinkHref(links: unknown, ...rels: string[]): string | null {
  for (const rel of rels) {
    const link = toArray(links).find((entry) => toRecord(entry).rel === rel)
    const href = toRecord(link).href
    if (typeof href === 'string' && href) return href
  }
  return null
}

function paypalNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be a whole number`)
  return parsed
}

/** A page number or size within the range the endpoint documents. */
export function paypalBoundedNumber(
  value: unknown,
  name: string,
  minimum: number,
  maximum: number
): number | undefined {
  const parsed = paypalNumber(value, name)
  if (parsed !== undefined && (parsed < minimum || parsed > maximum)) {
    throw new Error(`${name} must be from ${minimum} to ${maximum}`)
  }
  return parsed
}

export function paypalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  throw new Error('Expected true or false')
}

export function paypalText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  return text ? text : undefined
}

/** A text field PayPal requires, refused when blank so the request never goes out without it. */
export function paypalRequiredText(value: unknown, name: string): string {
  const text = paypalText(value)
  if (!text) throw new Error(`${name} is required`)
  return text
}

/** A comma-separated list, or an array, as trimmed non-blank strings. */
export function paypalList(value: unknown): string[] | undefined {
  const list = splitList(value)
  return list.length > 0 ? list : undefined
}

/**
 * An amount as PayPal sends it: a decimal string with a currency code. Taken only when both are
 * given; one without the other is refused, since PayPal requires both.
 */
export function paypalMoney(
  value: unknown,
  currencyCode: unknown,
  name: string
): PaypalMoney | undefined {
  const amount = paypalText(value)
  const currency = paypalText(currencyCode)?.toUpperCase()
  if (!amount && !currency) return undefined
  if (!amount || !currency) throw new Error(`${name} needs both an amount and a currency code`)
  if (!/^\d+(\.\d+)?$/.test(amount)) {
    throw new Error(`${name} must be a decimal number such as 10.00`)
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error('currencyCode must be a three-letter ISO 4217 code such as USD')
  }
  return { currency_code: currency, value: amount }
}

/**
 * The page, page size and total-count params of a PayPal list with these documented bounds. The
 * default page size is named only where PayPal documents one.
 */
export function paypalPageParams(
  maxPageSize: number,
  defaultPageSize: number | undefined,
  maxPage: number
) {
  return {
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Page number, from 1 to ${maxPage} (default 1)`,
    },
    pageSize: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Results per page, from 1 to ${maxPageSize}${defaultPageSize === undefined ? '' : ` (default ${defaultPageSize})`}`,
    },
    totalRequired: {
      type: 'boolean',
      required: false,
      visibility: 'user-or-llm',
      description: 'Also return totalItems and totalPages',
    },
  } as const satisfies ToolConfig['params']
}

/** The page query of a list whose page and page size have these documented bounds. */
export function paypalPageQuery(
  params: { page?: unknown; pageSize?: unknown; totalRequired?: unknown },
  maxPageSize: number,
  maxPage: number
) {
  return {
    page: paypalBoundedNumber(params.page, 'page', 1, maxPage),
    page_size: paypalBoundedNumber(params.pageSize, 'pageSize', 1, maxPageSize),
    total_required: paypalBoolean(params.totalRequired),
  }
}

export function paypalPageTotals(data: Record<string, unknown>) {
  return {
    totalItems: toNumberOrNull(data.total_items),
    totalPages: toNumberOrNull(data.total_pages),
  }
}
