import { isRecordLike, toRecord } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { parseJsonParam } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'

/** The error extractor of Freshdesk and Freshservice, which answer errors in the same shape. */
export const FRESHWORKS_ERROR_EXTRACTOR = 'freshworks-errors'

/** Freshworks APIs keep the API key off any redirect to another origin. */
export const FRESHWORKS_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
} as const satisfies HttpRedirectPolicy

/** Retries for a read, which is safe to repeat after a 429 or 5xx. */
export const FRESHWORKS_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

/** Freshdesk and Freshservice take the API key as the Basic username with any password. */
export function freshworksBasicHeaders(params: { accessToken: string }) {
  return {
    Authorization: `Basic ${Buffer.from(`${params.accessToken.trim()}:X`).toString('base64')}`,
    Accept: 'application/json',
  }
}

export function withJsonContentType(headers: Record<string, string>): Record<string, string> {
  return { ...headers, 'Content-Type': 'application/json' }
}

/** `base` plus `path`, with the query values that were given. */
export function freshworksUrl(
  base: string,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  const url = new URL(`${base}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    url.searchParams.set(key, String(value))
  }
  return url.toString()
}

export function freshworksWholeNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be a whole number`)
  return parsed
}

/**
 * An ID sent in a JSON body as a number. IDs are checked as digit text, which can run past 2^53;
 * a number that large would be rounded to another record's ID, so it is refused.
 */
export function freshworksNumericId(id: string, name: string): number {
  const parsed = Number(id)
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} is too large to send as a number`)
  return parsed
}

export function freshworksObject(
  value: unknown,
  name: string
): Record<string, unknown> | undefined {
  const parsed = parseJsonParam(value, name)
  if (parsed === undefined || parsed === null) return undefined
  if (!isRecordLike(parsed)) throw new Error(`${name} must be a JSON object`)
  return parsed
}

export function freshworksArray(value: unknown, name: string): unknown[] | undefined {
  const parsed = parseJsonParam(value, name)
  if (parsed === undefined || parsed === null) return undefined
  if (!Array.isArray(parsed)) throw new Error(`${name} must be a JSON array`)
  return parsed
}

/**
 * A list given as an array, a JSON array, or comma-separated text.
 * @throws a message naming the param when text starting with `[` is not a JSON array
 */
export function freshworksList(value: unknown, name: string): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const message = `${name} must be valid JSON`
  const entries = readListEntries(Array.isArray(value) ? value : String(value), message)
  if (!Array.isArray(entries)) throw new Error(message)
  return entries.map((entry) => String(entry).trim()).filter(Boolean)
}

/** Drops fields that were left empty: Freshworks APIs reject a body with fields they do not expect. */
export function freshworksBody(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  )
}

/** The body of an update, which must change at least one field. */
export function requireChanges(body: Record<string, unknown>): Record<string, unknown> {
  if (Object.keys(body).length === 0) throw new Error('Provide at least one field to change')
  return body
}

/**
 * A copy of a shared field map with the named fields required, in the same order, for a Create
 * tool whose Update counterpart takes every field as optional.
 */
export function requireParams<T extends ToolConfig['params']>(
  params: T,
  names: readonly (keyof T & string)[]
): ToolConfig['params'] {
  return Object.fromEntries(
    Object.entries(params).map(([name, param]) => [
      name,
      names.some((required) => required === name) ? { ...param, required: true } : param,
    ])
  )
}

export const NEXT_PAGE_OUTPUT = {
  type: 'number',
  description: 'Page to ask for next, or null on the last page',
  nullable: true,
} as const satisfies OutputProperty

function mapValue(value: unknown, property: OutputProperty): unknown {
  if (property.type === 'object' && property.properties && isRecordLike(value)) {
    return mapFreshworksFields(value, property.properties)
  }
  const itemProperties = property.type === 'array' ? property.items?.properties : undefined
  if (itemProperties && Array.isArray(value)) {
    return value.map((entry) => mapFreshworksFields(entry, itemProperties))
  }
  return value
}

/**
 * Reads the declared output fields from a Freshworks record, whose keys are the same names in
 * snake_case, including nested objects and lists of objects that declare their fields. An
 * optional field the response left out stays out; a missing list is `[]` unless it is nullable.
 */
export function mapFreshworksFields(
  value: unknown,
  properties: Record<string, OutputProperty>
): Record<string, unknown> {
  const source = toRecord(value)
  const mapped: Record<string, unknown> = {}
  for (const [name, property] of Object.entries(properties)) {
    const field = source[name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)]
    if (field === undefined && property.optional) continue
    mapped[name] =
      field === undefined || field === null
        ? property.type === 'array' && !property.nullable
          ? []
          : null
        : mapValue(field, property)
  }
  return mapped
}
