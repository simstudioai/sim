import { isRecordLike } from '@sim/utils/object'
import { parseUtcDateTime } from '@/lib/core/utils/utc-date-time'
import type { RipplingLeaveRequestFieldParams } from '@/tools/rippling/types'
import { LEAVE_REQUEST_OUTPUT_PROPERTIES, WORKER_CHANGE_EVENT_TYPES } from '@/tools/rippling/types'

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

const RIPPLING_FILTER_ID = /^[A-Za-z0-9_-]+$/
const RIPPLING_FIELD_KEY = /^[A-Za-z0-9_.-]+$/

/**
 * The `filter` expression for List worker changes, joining each set condition with `and`. Dates are
 * the unquoted `YYYY-MM-DDTHH:MM:SS` form Rippling compares with, in UTC. Text values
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
  if (params.since) {
    const since = parseUtcDateTime(params.since)
    if (!since) throw new Error('since must be an ISO 8601 date or date-time')
    conditions.push(`applied_on ge ${since.toISOString().slice(0, 19)}`)
  }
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

const LEAVE_REQUEST_BODY_FIELDS = {
  status: 'status',
  startDate: 'start_date',
  endDate: 'end_date',
  startTime: 'start_time',
  endTime: 'end_time',
  startDateCustomHours: 'start_date_custom_hours',
  endDateCustomHours: 'end_date_custom_hours',
  comments: 'comments',
  leaveTypeId: 'leave_type_id',
  leavePolicyId: 'leave_policy_id',
  leaveEventId: 'leave_event_id',
  reasonForLeave: 'reason_for_leave',
} as const satisfies Record<keyof RipplingLeaveRequestFieldParams, string>

const LEAVE_REQUEST_CUSTOM_HOURS = ['startDateCustomHours', 'endDateCustomHours'] as const

function isSet(value: unknown): boolean {
  return value != null && value !== ''
}

/**
 * The leave request fields a create or update sends, under Rippling's body names. A field left
 * blank is left out, so an update changes only what it names. Custom hours that are not a number
 * throw, rather than reaching Rippling as `null` and clearing the field.
 */
export function leaveRequestBody(params: RipplingLeaveRequestFieldParams): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const [param, field] of Object.entries(LEAVE_REQUEST_BODY_FIELDS)) {
    const value = params[param as keyof RipplingLeaveRequestFieldParams]
    if (isSet(value)) body[field] = value
  }
  for (const param of LEAVE_REQUEST_CUSTOM_HOURS) {
    const hours = params[param]
    if (isSet(hours)) {
      const value = String(hours).trim() === '' ? Number.NaN : Number(hours)
      if (!Number.isFinite(value)) {
        throw new Error(`${param} must be a number of hours, not "${String(hours)}"`)
      }
      body[LEAVE_REQUEST_BODY_FIELDS[param]] = value
    }
  }
  return body
}

/** Rippling requires one of these on create: "either leave_policy_id or leave_type_id". */
export function assertLeaveTypeOrPolicy(params: RipplingLeaveRequestFieldParams): void {
  if (!isSet(params.leaveTypeId) && !isSet(params.leavePolicyId)) {
    throw new Error('Set leaveTypeId (from List Leave Types) or leavePolicyId')
  }
}

/**
 * Rippling's rule for a status change on update: it goes in its own PATCH, with `worker_id`,
 * `start_date` and `end_date` set to the request's current values, and no other field edits.
 * `PENDING` is never a change (only a pending request can be edited), so it may go with edits, as in
 * Rippling's own "edit a pending request" example.
 * Checked before sending so the call fails here instead of as a Rippling 400.
 */
export function assertStatusChangeAlone(
  params: RipplingLeaveRequestFieldParams & { workerId?: string }
): void {
  if (!isSet(params.status) || params.status === 'PENDING') return
  const others = (
    Object.keys(LEAVE_REQUEST_BODY_FIELDS) as (keyof RipplingLeaveRequestFieldParams)[]
  ).filter(
    (param) =>
      param !== 'status' && param !== 'startDate' && param !== 'endDate' && isSet(params[param])
  )
  if (others.length > 0) {
    throw new Error(
      `Change status in its own update: leave ${others.join(', ')} blank and edit them separately`
    )
  }
  const missing = (['workerId', 'startDate', 'endDate'] as const).filter(
    (param) => !isSet(params[param])
  )
  if (missing.length > 0) {
    throw new Error(
      `A status change needs ${missing.join(', ')} set to the leave request's current values`
    )
  }
}

/** A leave request response as the get, create and update tools output it. */
export function leaveRequestOutput(data: Record<string, unknown>): Record<string, unknown> {
  return {
    ...pickOutputFields(data, LEAVE_REQUEST_OUTPUT_PROPERTIES),
    days_take_off: Array.isArray(data.days_take_off) ? data.days_take_off : [],
    __meta: data.__meta ?? null,
  }
}
