import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { UserFailure } from '@/lib/core/errors/user-failure'
import type {
  SequenzyEventSubscriber,
  SequenzySubscriberDetail,
  SequenzySubscriberListMembership,
  SequenzySubscriberRecord,
  SequenzyTagSubscriber,
} from '@/tools/sequenzy/types'
import type { ToolConfig } from '@/tools/types'

/** Base URL for the Sequenzy REST API v1. */
export const SEQUENZY_API_BASE = 'https://api.sequenzy.com/api/v1'

export const sequenzyOAuth = {
  required: true,
  provider: 'sequenzy',
  credentialKind: 'service-account',
} as const

export const sequenzyAuthParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Sequenzy API key resolved from the selected credential',
  },
} as const satisfies ToolConfig['params']

/** Builds standard Bearer auth headers for Sequenzy REST API requests. */
export function sequenzyHeaders(
  accessToken: string | undefined,
  hasBody = false
): Record<string, string> {
  const token = accessToken?.trim()
  if (!token) {
    throw new UserFailure('Select a Sequenzy credential to run this tool')
  }
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
  }
}

/**
 * Parses a JSON object provided either as a structured object or a JSON string.
 * Empty strings and nullish values return `undefined`.
 */
export function parseSequenzyJsonObject(
  value: unknown,
  fieldName: string
): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error(`${fieldName} must be valid JSON`)
    }
  }
  if (!isRecordLike(parsed) || Array.isArray(parsed)) {
    throw new Error(`${fieldName} must be a JSON object`)
  }
  return parsed
}

/**
 * Normalizes a string list provided as an array, a JSON array string, or a comma-separated string.
 * Returns `undefined` when no non-empty values are present.
 */
export function parseSequenzyStringList(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (Array.isArray(value)) {
    const items = value
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item) => item.length > 0)
    return items.length > 0 ? items : undefined
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    if (trimmed.startsWith('[')) {
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        throw new Error(`${fieldName} must be a valid JSON array or comma-separated list`)
      }
      if (!Array.isArray(parsed)) {
        throw new Error(`${fieldName} must be a JSON array or comma-separated list`)
      }
      const items = parsed
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => item.length > 0)
      return items.length > 0 ? items : undefined
    }
    const items = trimmed
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    return items.length > 0 ? items : undefined
  }
  throw new Error(`${fieldName} must be an array of strings or a comma-separated string`)
}

/**
 * Formats a recipient list for Sequenzy's `to`/`cc`/`bcc` fields: a single email string
 * when one recipient is given, or a string array when multiple are given.
 */
export function normalizeSequenzyRecipients(
  value: string | string[] | undefined,
  fieldName: string
): string | string[] | undefined {
  const items = parseSequenzyStringList(value, fieldName)
  if (!items || items.length === 0) return undefined
  return items.length === 1 ? items[0] : items
}

/** Normalizes a string or string[] response field into a string array. */
export function toStringArray(value: unknown): string[] {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? [trimmed] : []
  }
  return toArray(value).filter((item): item is string => typeof item === 'string')
}

/** Extracts an API error message from a Sequenzy JSON response body. */
export function extractSequenzyError(data: Record<string, unknown>, fallback: string): string {
  if (typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim()
  }
  const nestedError = toRecordOrNull(data.error)
  if (nestedError && typeof nestedError.message === 'string' && nestedError.message.trim()) {
    return nestedError.message.trim()
  }
  if (typeof data.message === 'string' && data.message.trim()) {
    return data.message.trim()
  }
  return fallback
}

export function mapSequenzySubscriberRecord(raw: unknown): SequenzySubscriberRecord {
  const sub = toRecord(raw)
  return {
    id: typeof sub.id === 'string' ? sub.id : '',
    email: toStringOrNull(sub.email),
    externalId: toStringOrNull(sub.externalId),
    firstName: toStringOrNull(sub.firstName),
    lastName: toStringOrNull(sub.lastName),
    status: typeof sub.status === 'string' ? sub.status : 'active',
    tags: toStringArray(sub.tags),
    customAttributes: toRecordOrNull(sub.customAttributes),
    createdAt: toStringOrNull(sub.createdAt),
    updatedAt: toStringOrNull(sub.updatedAt),
    unsubscribedAt: toStringOrNull(sub.unsubscribedAt),
    created: Boolean(sub.created),
    updated: Boolean(sub.updated),
    skipped: Boolean(sub.skipped),
  }
}

function mapSequenzyListMembership(raw: unknown): SequenzySubscriberListMembership {
  const item = toRecord(raw)
  return {
    id: typeof item.id === 'string' ? item.id : '',
    name: typeof item.name === 'string' ? item.name : '',
    description: toStringOrNull(item.description),
    isPrivate: Boolean(item.isPrivate),
    subscribedAt: toStringOrNull(item.subscribedAt),
    unsubscribedAt: toStringOrNull(item.unsubscribedAt),
  }
}

export function mapSequenzySubscriberDetail(raw: unknown): SequenzySubscriberDetail {
  const sub = toRecord(raw)
  return {
    id: typeof sub.id === 'string' ? sub.id : '',
    email: toStringOrNull(sub.email),
    externalId: toStringOrNull(sub.externalId),
    firstName: toStringOrNull(sub.firstName),
    lastName: toStringOrNull(sub.lastName),
    timezone: toStringOrNull(sub.timezone),
    status: typeof sub.status === 'string' ? sub.status : 'active',
    phone: toStringOrNull(sub.phone),
    smsStatus: toStringOrNull(sub.smsStatus),
    tags: toStringArray(sub.tags),
    lists: toArray(sub.lists).map(mapSequenzyListMembership),
    customAttributes: toRecordOrNull(sub.customAttributes),
    createdAt: toStringOrNull(sub.createdAt),
    updatedAt: toStringOrNull(sub.updatedAt),
    unsubscribedAt: toStringOrNull(sub.unsubscribedAt),
  }
}

export function mapSequenzyEventSubscriber(raw: unknown): SequenzyEventSubscriber {
  const sub = toRecord(raw)
  return {
    id: typeof sub.id === 'string' ? sub.id : '',
    email: toStringOrNull(sub.email),
    externalId: toStringOrNull(sub.externalId),
    created: Boolean(sub.created),
  }
}

export function mapSequenzyTagSubscriber(raw: unknown): SequenzyTagSubscriber {
  const sub = toRecord(raw)
  return {
    ...mapSequenzyEventSubscriber(sub),
    tags: toStringArray(sub.tags),
  }
}
