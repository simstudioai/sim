import { toNumberOrNull } from '@sim/utils/coerce'
import { toRecord } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import { parseIntegerParam } from '@/tools/shared/integer-param'
import { parseJsonParam } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Every Brevo API call goes to this one host: https://developers.brevo.com/docs/how-it-works */
const BREVO_API_BASE = 'https://api.brevo.com/v3'

/** Brevo tools authenticate with a saved API key. */
export const BREVO_OAUTH = {
  required: true,
  provider: 'brevo',
  credentialKind: 'service-account',
} as const

export const BREVO_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Brevo API key resolved from the selected credential',
  },
} as const satisfies ToolConfig['params']

/** Builds an absolute Brevo API URL, skipping empty query values. */
export function brevoUrl(
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  const url = new URL(`${BREVO_API_BASE}${path}`)
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    url.searchParams.set(name, String(value))
  }
  return url.toString()
}

/** Brevo takes the API key in the `api-key` header. An Agent tool with no credential has none. */
export function brevoHeaders(params: { accessToken?: string }): Record<string, string> {
  const apiKey = params.accessToken?.trim()
  if (!apiKey) throw new UserFailure('Select a Brevo credential to run this tool')
  return { 'api-key': apiKey, Accept: 'application/json' }
}

export function brevoJsonHeaders(params: { accessToken?: string }): Record<string, string> {
  return { ...brevoHeaders(params), 'Content-Type': 'application/json' }
}

const BREVO_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

/** A read, safe to repeat after a 429 or 5xx. */
export const BREVO_READ = { method: 'GET', headers: brevoHeaders, retry: BREVO_RETRY } as const

/**
 * The offset paging params of a Brevo list endpoint, whose page size and default differ per
 * endpoint. One call returns one page; pass `offset` + `limit` to read the next.
 */
export function brevoPageParams(defaultLimit: number, maxLimit: number) {
  return {
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: `Results per page, up to ${maxLimit} (default ${defaultLimit})`,
    },
    offset: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Index of the first result to return (default 0)',
    },
    sort: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Order by creation date: desc (newest first, default) or asc',
    },
  } as const satisfies ToolConfig['params']
}

/** The `limit`, `offset` and `sort` query of a paged read, checked against the endpoint's limit. */
export function brevoPageQuery(
  params: { limit?: number; offset?: number; sort?: string },
  maxLimit: number,
  minLimit = 1
) {
  const sort = params.sort?.trim()
  if (sort && sort !== 'asc' && sort !== 'desc') throw new Error('sort must be asc or desc')
  return {
    limit: parseIntegerParam(params.limit, 'limit', { min: minLimit, max: maxLimit }),
    offset: parseIntegerParam(params.offset, 'offset', { min: 0 }),
    sort: sort || undefined,
  }
}

/** The `startDate` and `endDate` of a read, trimmed; Brevo takes both or neither. */
export function brevoDateRange(params: { startDate?: string; endDate?: string }) {
  const startDate = params.startDate?.trim() || undefined
  const endDate = params.endDate?.trim() || undefined
  if (Boolean(startDate) !== Boolean(endDate)) {
    throw new Error('Give startDate and endDate together')
  }
  return { startDate, endDate }
}

/** A numeric Brevo ID for a URL path; anything but digits is refused. */
export function brevoId(value: unknown, name: string): string {
  const text = String(value ?? '').trim()
  if (!/^[1-9]\d{0,18}$/.test(text)) throw new Error(`${name} must be a numeric Brevo ID`)
  return text
}

/** A free-form path segment (an email, an ext_id, a template's custom ID), encoded. */
export function brevoSegment(value: unknown, name: string): string {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${name} is required`)
  return safeUrlPathSegment(value, name)
}

/**
 * A list given as an array, a JSON array, or comma-separated text, as trimmed non-empty strings.
 * @throws a message naming the param when text starting with `[` is not a JSON array
 */
export function brevoList(value: unknown, name: string): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const message = `${name} must be a list of values`
  const entries = readListEntries(Array.isArray(value) ? value : String(value), message)
  if (!Array.isArray(entries)) throw new Error(message)
  const list = entries.map((entry) => String(entry).trim()).filter(Boolean)
  return list.length > 0 ? list : undefined
}

/** A list of numeric Brevo IDs. */
export function brevoIdList(value: unknown, name: string): number[] | undefined {
  return brevoList(value, name)?.map((entry) => Number(brevoId(entry, name)))
}

export function brevoArray(value: unknown, name: string): unknown[] | undefined {
  const parsed = parseJsonParam(value, name)
  if (parsed === undefined || parsed === null) return undefined
  if (!Array.isArray(parsed)) throw new Error(`${name} must be a JSON array`)
  return parsed
}

/** Drops fields left empty, so Brevo keeps its own defaults for them. */
export function brevoBody(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  )
}

/**
 * Picks the documented fields of a Brevo object, by their output names. A field the response
 * may leave out (`optional`) is skipped when absent; any other missing field becomes `null`, or
 * `[]` for an array.
 */
export function pickBrevo(
  value: unknown,
  properties: Record<string, OutputProperty>
): Record<string, unknown> {
  const source = toRecord(value)
  const picked: Record<string, unknown> = {}
  for (const [name, property] of Object.entries(properties)) {
    const field = source[name]
    if (field === undefined && property.optional) continue
    picked[name] = field ?? (property.type === 'array' ? [] : null)
  }
  return picked
}

/** The `id` Brevo returns when it creates an object; null when the reply has no body. */
export async function createdId(response: Response): Promise<number | null> {
  const text = await response.text()
  if (!text.trim()) return null
  const id = toRecord(JSON.parse(text)).id
  return toNumberOrNull(id)
}
