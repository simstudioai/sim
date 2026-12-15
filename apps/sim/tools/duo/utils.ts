import { toBooleanFromInput, toNumberOrNull } from '@sim/utils/coerce'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { describeDuoFailure } from '@/tools/duo/failure'
import { readJsonObject } from '@/tools/shared/json-param'
import { readListEntries } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

/**
 * How a Duo call is built and read: the credential params, the parsers for tool input, and Duo's
 * `{ stat, response }` envelope. What the tools return from the answer is in `records.ts`.
 */

export const DUO_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Secret key from the selected Duo credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'API hostname from the selected Duo credential',
  },
  providerWorkspaceId: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Integration key from the selected Duo credential',
  },
} as const satisfies ToolConfig['params']

export const DUO_OAUTH = {
  required: true,
  provider: 'duo',
  credentialKind: 'service-account',
  authoritativeParams: ['domain', 'providerWorkspaceId'],
} as const

type DuoBody = Pick<Response, 'json'>

/** Unwraps Duo's `{ stat, response }` envelope, refusing anything else. */
async function readDuoEnvelope(source: DuoBody): Promise<Record<string, unknown>> {
  const data: unknown = await source.json()
  if (!isRecordLike(data) || data.stat !== 'OK' || !('response' in data)) {
    const message = isRecordLike(data) ? describeDuoFailure(data) : undefined
    throw new Error(message ?? 'Duo returned an unexpected response')
  }
  return data
}

export async function readDuoRecord(source: DuoBody): Promise<Record<string, unknown>> {
  const { response } = await readDuoEnvelope(source)
  if (!isRecordLike(response)) throw new Error('Duo returned an unexpected response')
  return response
}

/** The `response` of a call whose documented answer is a bare string. */
export async function readDuoString(source: DuoBody): Promise<string> {
  const { response } = await readDuoEnvelope(source)
  if (typeof response !== 'string') throw new Error('Duo returned an unexpected response')
  return response
}

/** Confirms a call that answers with nothing of use succeeded. */
export async function assertDuoSuccess(source: DuoBody): Promise<void> {
  await readDuoEnvelope(source)
}

export async function readDuoResponse(source: DuoBody): Promise<unknown> {
  return (await readDuoEnvelope(source)).response
}

/** A page of records with Duo's offset paging state. */
export async function readDuoPage(source: DuoBody) {
  const envelope = await readDuoEnvelope(source)
  if (!Array.isArray(envelope.response) || !envelope.response.every(isRecordLike)) {
    throw new Error('Duo returned an unexpected response')
  }
  const metadata = toRecord(envelope.metadata)
  return {
    items: envelope.response as Record<string, unknown>[],
    nextOffset: toNumberOrNull(metadata.next_offset),
    totalObjects: toNumberOrNull(metadata.total_objects),
  }
}

/** An optional whole number within bounds, whether typed, referenced, or chosen by a model. */
export function duoInteger(
  value: unknown,
  label: string,
  bounds: { min: number; max?: number }
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  const { min, max } = bounds
  if (!Number.isInteger(parsed) || parsed < min || (max !== undefined && parsed > max)) {
    throw new Error(
      `${label} must be a whole number ${max === undefined ? `of at least ${min}` : `from ${min} to ${max}`}`
    )
  }
  return parsed
}

export function duoPaging(params: { limit?: unknown; offset?: unknown }, maxLimit: number) {
  return {
    limit: duoInteger(params.limit, 'Limit', { min: 1, max: maxLimit }),
    offset: duoInteger(params.offset, 'Offset', { min: 0 }),
  }
}

/** A time Duo's logs take, in Unix milliseconds, from milliseconds, seconds, or an ISO date. */
function duoTimeMs(value: unknown, label: string): number {
  const text = duoText(value, label)
  const time = /^\d+$/.test(text) ? Number(text) * (text.length <= 10 ? 1000 : 1) : Date.parse(text)
  if (!Number.isSafeInteger(time)) throw new Error(`${label} must be a date or a Unix time`)
  return time
}

/** The window of a log query, which Duo requires to be non-empty. */
export function duoLogWindow(params: { mintime?: unknown; maxtime?: unknown }) {
  const mintime = duoTimeMs(params.mintime, 'Start time')
  const maxtime = duoTimeMs(params.maxtime, 'End time')
  if (mintime >= maxtime) throw new Error('Start time must be before end time')
  return { mintime: String(mintime), maxtime: String(maxtime) }
}

/** A token lookup: Duo needs both the type and the serial number, or neither. */
export function duoTokenLookup(params: { tokenType?: unknown; serial?: unknown }) {
  const type = duoOptionalText(params.tokenType)
  const serial = duoOptionalText(params.serial)
  if (Boolean(type) !== Boolean(serial)) {
    throw new Error('Give both the token type and the serial number, or neither')
  }
  return { type, serial }
}

/**
 * A page of log events. Duo nests them with their paging state under `response`, and gives the
 * next page's offset as `[ms, txid]` for authentication logs and as `"ms,txid"` elsewhere; both
 * become the `"ms,txid"` the next request takes.
 */
export async function readDuoLogPage(source: DuoBody, key: 'authlogs' | 'items') {
  const response = await readDuoRecord(source)
  const events = response[key]
  if (!Array.isArray(events) || !events.every(isRecordLike)) {
    throw new Error('Duo returned an unexpected response')
  }
  const metadata = toRecord(response.metadata)
  return {
    events: events as Record<string, unknown>[],
    nextOffset: [metadata.next_offset].flat().join(',') || null,
    totalObjects: toNumberOrNull(metadata.total_objects),
  }
}

/** Trims text and drops blank values, so an empty field never overwrites what Duo has stored. */
export function duoFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields)
      .map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value])
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
  )
}

/** Body of an update, refusing one that would change nothing. */
export function duoChanges(fields: Record<string, unknown>): Record<string, unknown> {
  const changes = duoFields(fields)
  if (Object.keys(changes).length === 0) throw new Error('Set at least one field to update')
  return changes
}

/** The values of a list field, from an array, a JSON array string, or comma-separated text. */
export function duoList(value: unknown, label: string, max?: number): string[] {
  const invalid = `${label} must be a JSON array or a comma-separated list`
  const list = readListEntries(value ?? [], invalid)
  if (!Array.isArray(list) || !list.every((item) => typeof item === 'string')) {
    throw new Error(invalid)
  }
  const items = list.map((item) => item.trim()).filter(Boolean)
  if (items.length === 0) throw new Error(`Provide at least one of the ${label}`)
  if (max !== undefined && items.length > max) throw new Error(`Provide at most ${max} ${label}`)
  return items
}

/** A list filter, which may be left blank. */
export function duoOptionalList(value: unknown, label: string): string[] | undefined {
  const blank = value === undefined || value === null || String(value).trim() === ''
  return blank ? undefined : duoList(value, label)
}

/** Text from a field that may hold a number (a referenced passcode or ID), or nothing. */
export function duoOptionalText(value: unknown): string | undefined {
  const text = typeof value === 'number' ? String(value) : value
  return (typeof text === 'string' && text.trim()) || undefined
}

export function duoText(value: unknown, label: string): string {
  const text = duoOptionalText(value)
  if (!text) throw new Error(`${label} is required`)
  return text
}

/**
 * Query finding one user. Duo answers a blank lookup with every user, so a blank one, such as an
 * empty reference, is refused rather than sent.
 */
export function duoLookup(params: { username?: unknown; email?: unknown }) {
  const username = duoOptionalText(params.username)
  const email = duoOptionalText(params.email)
  if (Boolean(username) === Boolean(email)) {
    throw new Error('Provide either a username or an email, and not both')
  }
  return { username, email }
}

/** The one person a call names, by username or by Duo user ID. */
export function duoPerson(params: { username?: unknown; userId?: unknown }) {
  const username = duoOptionalText(params.username)
  const userId = duoOptionalText(params.userId)
  if (Boolean(username) === Boolean(userId)) {
    throw new Error('Provide either a username or a user ID, and not both')
  }
  return duoFields({ username, user_id: userId })
}

/** Duo's spelling of a quarantine choice, which must be stated rather than assumed. */
export function quarantineStatus(value: unknown): 'true' | 'false' {
  const quarantined = toBooleanFromInput(value)
  if (quarantined === undefined)
    throw new Error('Choose whether to quarantine or restore the phone')
  return quarantined ? 'true' : 'false'
}

/** Push details as the URL-encoded pairs Duo Mobile shows. */
export function duoPushInfo(value: unknown): string | undefined {
  const details = readJsonObject(value, 'Push details must be a JSON object')
  if (!details) return undefined
  return Object.entries(details)
    .map(([key, entry]) => {
      const text = typeof entry === 'string' ? entry : JSON.stringify(entry)
      return `${encodeURIComponent(key)}=${encodeURIComponent(text)}`
    })
    .join('&')
}
