import { isRecordLike } from '@sim/utils/object'
import { WORKER_CHANGE_EVENT_TYPES } from '@/tools/rippling/types'

/**
 * The `cursor` query value inside a Rippling `next_link`, so a caller can pass it back as the
 * list tool's `cursor` param. Rippling returns the next page as a full URL
 * (`https://rest.ripplingapis.com/workers/?cursor=...`); null when there is no next page or the
 * link carries no cursor.
 */
export function nextCursorFromLink(nextLink: unknown): string | null {
  if (typeof nextLink !== 'string' || nextLink === '') return null
  try {
    return new URL(nextLink, 'https://rest.ripplingapis.com').searchParams.get('cursor')
  } catch {
    return null
  }
}

/** `?cursor=<cursor>` for a list endpoint that takes no other query params, or `''` without one. */
export function cursorQuery(cursor: string | undefined): string {
  return cursor ? `?${new URLSearchParams({ cursor }).toString()}` : ''
}

/** Each key of `properties` read from a Rippling response object, `null` where the response omits it. */
export function pickOutputFields(
  source: Record<string, unknown>,
  properties: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(Object.keys(properties).map((key) => [key, source[key] ?? null]))
}

/**
 * `value[key]` when `value` is an object already wrapped in the body key the tool adds itself
 * (`{ "draft_hires": [...] }`), else `value`. Older block wand prompts generated the wrapped form,
 * which the tool then wrapped a second time.
 */
export function unwrapBodyKey(value: unknown, key: string): unknown {
  return isRecordLike(value) && key in value ? value[key] : value
}

/**
 * The field values of a custom object record body, keyed by field API name. Accepts an object or
 * a JSON string of one (a tool call can reach the tool with the raw string when the block mapper
 * throws); absent data reads as no fields. Throws on anything else, so a malformed payload fails
 * instead of sending an empty create or a no-op update.
 */
export function customObjectRecordFields(data: unknown): Record<string, unknown> {
  if (data == null || data === '') return {}
  let fields: unknown = data
  if (typeof data === 'string') {
    try {
      fields = JSON.parse(data)
    } catch {
      fields = undefined
    }
  }
  if (!isRecordLike(fields)) {
    throw new Error('data must be a JSON object of field values keyed by field API name')
  }
  return fields
}

/**
 * An ISO 8601 date or date-time as the `YYYY-MM-DDTHH:MM:SS` UTC value Rippling filters compare
 * dates with; a value without an offset is read as UTC. Throws on anything else, so a typo fails
 * instead of being sent as an unbounded filter.
 */
function ripplingFilterDateTime(value: string, field: string): string {
  const trimmed = value.trim()
  const withZone = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed) ? `${trimmed}Z` : trimmed
  const date = new Date(withZone)
  if (!/^\d{4}-\d{2}-\d{2}(T|$)/.test(trimmed) || Number.isNaN(date.getTime())) {
    throw new Error(`${field} must be an ISO 8601 date or date-time`)
  }
  return date.toISOString().slice(0, 19)
}

const RIPPLING_FILTER_ID = /^[A-Za-z0-9_-]+$/
const RIPPLING_FIELD_KEY = /^[A-Za-z0-9_.-]+$/

/**
 * The `filter` expression for List worker changes, joining each set condition with `and`. Values
 * are checked against their documented shapes before they are quoted, so a value cannot close the
 * quote and add conditions of its own.
 */
export function workerChangesFilter(params: {
  since?: string
  workerId?: string
  eventType?: string
  fieldKey?: string
}): string | undefined {
  const conditions: string[] = []
  const since = params.since?.trim()
  if (since) conditions.push(`applied_on ge ${ripplingFilterDateTime(since, 'since')}`)
  const workerId = params.workerId?.trim()
  if (workerId) {
    if (!RIPPLING_FILTER_ID.test(workerId)) throw new Error('workerId must be a Rippling worker ID')
    conditions.push(`worker_id eq '${workerId}'`)
  }
  const eventType = params.eventType?.trim()
  if (eventType) {
    if (!(WORKER_CHANGE_EVENT_TYPES as readonly string[]).includes(eventType)) {
      throw new Error(`eventType must be one of ${WORKER_CHANGE_EVENT_TYPES.join(', ')}`)
    }
    conditions.push(`event_type eq '${eventType}'`)
  }
  const fieldKey = params.fieldKey?.trim()
  if (fieldKey) {
    if (!RIPPLING_FIELD_KEY.test(fieldKey)) {
      throw new Error('fieldKey must be a field key from List worker change fields')
    }
    conditions.push(`field_key eq '${fieldKey}'`)
  }
  return conditions.length > 0 ? conditions.join(' and ') : undefined
}
