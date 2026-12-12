import {
  toBooleanFromInput,
  toBooleanOrNull,
  toNumberOrNull,
  toStringOrNull,
} from '@sim/utils/coerce'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { describeDuoFailure } from '@/tools/duo/failure'
import type { OutputProperty, ToolConfig } from '@/tools/types'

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
  const parsed = /^\d+$/.test(text) ? Number(text) : Date.parse(text)
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} must be a date or a Unix time`)
  return text.length <= 10 && /^\d+$/.test(text) ? parsed * 1000 : parsed
}

/** The window of a log query, which Duo requires to be non-empty. */
export function duoLogWindow(params: { mintime?: unknown; maxtime?: unknown }) {
  const mintime = duoTimeMs(params.mintime, 'Start time')
  const maxtime = duoTimeMs(params.maxtime, 'End time')
  if (mintime >= maxtime) throw new Error('Start time must be before end time')
  return { mintime: String(mintime), maxtime: String(maxtime) }
}

/** A list that must name at least one value. */
export function duoRequiredList(value: unknown, label: string): string[] {
  const items = duoList(value, label)
  if (!items) throw new Error(`${label} are required`)
  return items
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

/** A list of values from an array, a JSON array string, or comma-separated text. */
export function duoList(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let list: unknown = value
  if (typeof value === 'string') {
    const text = value.trim()
    try {
      list = text.startsWith('[') ? JSON.parse(text) : text.split(',')
    } catch {
      throw new Error(`${label} must be a JSON array or a comma-separated list`)
    }
  }
  if (!Array.isArray(list) || !list.every((item) => typeof item === 'string')) {
    throw new Error(`${label} must be a JSON array or a comma-separated list`)
  }
  const items = list.map((item) => item.trim()).filter(Boolean)
  return items.length > 0 ? items : undefined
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
  const offset = metadata.next_offset
  const nextOffset = Array.isArray(offset)
    ? offset.every((part) => typeof part === 'string' || typeof part === 'number') &&
      offset.length > 0
      ? offset.join(',')
      : null
    : toStringOrNull(offset)
  return {
    events: events as Record<string, unknown>[],
    nextOffset: nextOffset || null,
    totalObjects: toNumberOrNull(metadata.total_objects),
  }
}

/** Drops blank values, so an empty field never clears what Duo has stored. */
export function duoFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  )
}

/** Body of an update, refusing one that would change nothing. */
export function duoChanges(fields: Record<string, unknown>): Record<string, unknown> {
  const changes = duoFields(fields)
  if (Object.keys(changes).length === 0) throw new Error('Set at least one field to update')
  return changes
}

/** Up to 100 user IDs from an array, a JSON array string, or comma-separated text. */
export function duoUserIds(value: unknown): string[] {
  let list: unknown = value
  if (typeof value === 'string') {
    const text = value.trim()
    try {
      list = text.startsWith('[') ? JSON.parse(text) : text.split(',')
    } catch {
      throw new Error('User IDs must be a JSON array or a comma-separated list')
    }
  }
  if (!Array.isArray(list) || !list.every((id) => typeof id === 'string')) {
    throw new Error('User IDs must be a JSON array or a comma-separated list')
  }
  const ids = list.map((id) => id.trim()).filter(Boolean)
  if (ids.length === 0 || ids.length > 100) throw new Error('Provide 1 to 100 user IDs')
  return ids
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
export function duoPerson(params: {
  username?: unknown
  userId?: unknown
}): Record<string, string> {
  const username = duoOptionalText(params.username)
  const userId = duoOptionalText(params.userId)
  if (Boolean(username) === Boolean(userId)) {
    throw new Error('Provide either a username or a user ID, and not both')
  }
  return username ? { username } : { user_id: userId ?? '' }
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
  if (value === undefined || value === null || value === '') return undefined
  let details: unknown = value
  if (typeof value === 'string') {
    try {
      details = JSON.parse(value)
    } catch {
      throw new Error('Push details must be a JSON object')
    }
  }
  if (!isRecordLike(details)) throw new Error('Push details must be a JSON object')
  return Object.entries(details)
    .map(([key, entry]) => {
      const text = typeof entry === 'string' ? entry : JSON.stringify(entry)
      return `${encodeURIComponent(key)}=${encodeURIComponent(text)}`
    })
    .join('&')
}

function requireId(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string' || !value) throw new Error('Duo returned an unexpected response')
  return value
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecordLike) : []
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}

export function mapDuoGroup(group: Record<string, unknown>) {
  return {
    groupId: requireId(group, 'group_id'),
    name: toStringOrNull(group.name),
    description: toStringOrNull(group.desc),
    status: toStringOrNull(group.status),
  }
}

export function mapDuoPhone(phone: Record<string, unknown>) {
  return {
    phoneId: requireId(phone, 'phone_id'),
    number: toStringOrNull(phone.number),
    name: toStringOrNull(phone.name),
    extension: toStringOrNull(phone.extension),
    type: toStringOrNull(phone.type),
    platform: toStringOrNull(phone.platform),
    model: toStringOrNull(phone.model),
    osVersion: toStringOrNull(phone.os_version),
    appVersion: toStringOrNull(phone.app_version),
    activated: toBooleanOrNull(phone.activated),
    capabilities: strings(phone.capabilities),
    quarantined: toBooleanOrNull(phone.quarantined),
    tampered: toStringOrNull(phone.tampered),
    screenLock: toStringOrNull(phone.screenlock),
    encrypted: toStringOrNull(phone.encrypted),
    lastSeen: toStringOrNull(phone.last_seen),
    users: records(phone.users).map((user) => ({
      userId: toStringOrNull(user.user_id),
      username: toStringOrNull(user.username),
      email: toStringOrNull(user.email),
    })),
  }
}

export function mapDuoUser(user: Record<string, unknown>) {
  return {
    userId: requireId(user, 'user_id'),
    username: toStringOrNull(user.username),
    email: toStringOrNull(user.email),
    realName: toStringOrNull(user.realname),
    firstName: toStringOrNull(user.firstname),
    lastName: toStringOrNull(user.lastname),
    status: toStringOrNull(user.status),
    lockoutReason: toStringOrNull(user.lockout_reason),
    isEnrolled: toBooleanOrNull(user.is_enrolled),
    created: toNumberOrNull(user.created),
    lastLogin: toNumberOrNull(user.last_login),
    lastDirectorySync: toNumberOrNull(user.last_directory_sync),
    directoryKey: toStringOrNull(user.directory_key),
    notes: toStringOrNull(user.notes),
    aliases: toRecord(user.aliases),
    customAttributes: toRecord(user.custom_attributes),
    groups: records(user.groups).map(mapDuoGroup),
    phones: records(user.phones).map(mapDuoPhone),
    hardwareTokens: records(user.tokens).map((token) => ({
      tokenId: toStringOrNull(token.token_id),
      type: toStringOrNull(token.type),
      serial: toStringOrNull(token.serial),
    })),
    webauthnCredentials: records(user.webauthncredentials).map((credential) => ({
      webauthnKey: toStringOrNull(credential.webauthnkey),
      name: toStringOrNull(credential.credential_name),
      label: toStringOrNull(credential.label),
      dateAdded: toNumberOrNull(credential.date_added),
      dateLastUsed: toNumberOrNull(credential.date_last_used),
    })),
  }
}

export function mapDuoBypassCode(code: Record<string, unknown>) {
  const user = toRecord(code.user)
  return {
    bypassCodeId: requireId(code, 'bypass_code_id'),
    adminEmail: toStringOrNull(code.admin_email),
    created: toNumberOrNull(code.created),
    expiration: toNumberOrNull(code.expiration),
    reuseCount: toNumberOrNull(code.reuse_count),
    userId: toStringOrNull(user.user_id),
    username: toStringOrNull(user.username),
  }
}

type DuoProperties = Record<string, OutputProperty>

export const DUO_GROUP_PROPERTIES = {
  groupId: { type: 'string', description: 'Group ID' },
  name: { type: 'string', description: 'Group name', optional: true },
  description: { type: 'string', description: 'Group description', optional: true },
  status: {
    type: 'string',
    description: 'Sign-in status of every member: Active, Bypass, or Disabled (casing varies)',
    optional: true,
  },
} as const satisfies DuoProperties

export const DUO_PHONE_PROPERTIES = {
  phoneId: { type: 'string', description: 'Phone ID' },
  number: { type: 'string', description: 'Phone number', optional: true },
  name: { type: 'string', description: 'Label', optional: true },
  extension: { type: 'string', description: 'Extension', optional: true },
  type: { type: 'string', description: 'Unknown, Mobile, or Landline', optional: true },
  platform: { type: 'string', description: 'Phone platform', optional: true },
  model: { type: 'string', description: 'Phone model', optional: true },
  osVersion: { type: 'string', description: 'Operating system version', optional: true },
  appVersion: { type: 'string', description: 'Duo Mobile version', optional: true },
  activated: { type: 'boolean', description: 'Whether Duo Mobile is activated', optional: true },
  capabilities: {
    type: 'array',
    description: 'What the phone can do: auto, push, sms, phone, mobile_otp',
    items: { type: 'string' },
  },
  quarantined: { type: 'boolean', description: 'Whether it is quarantined', optional: true },
  tampered: { type: 'string', description: 'Whether it is jailbroken or rooted', optional: true },
  screenLock: { type: 'string', description: 'Screen lock state', optional: true },
  encrypted: { type: 'string', description: 'Encryption state', optional: true },
  lastSeen: { type: 'string', description: 'When Duo Mobile last made contact', optional: true },
  users: {
    type: 'array',
    description: 'People who use the phone',
    items: {
      type: 'object',
      properties: {
        userId: { type: 'string', description: 'User ID', optional: true },
        username: { type: 'string', description: 'Username', optional: true },
        email: { type: 'string', description: 'Email', optional: true },
      },
    },
  },
} as const satisfies DuoProperties

export const DUO_USER_PROPERTIES = {
  userId: { type: 'string', description: 'User ID' },
  username: { type: 'string', description: 'Username', optional: true },
  email: { type: 'string', description: 'Email', optional: true },
  realName: { type: 'string', description: 'Display name', optional: true },
  firstName: { type: 'string', description: 'First name', optional: true },
  lastName: { type: 'string', description: 'Last name', optional: true },
  status: {
    type: 'string',
    description: 'active, bypass, disabled, locked out, or pending deletion',
    optional: true,
  },
  lockoutReason: { type: 'string', description: 'Why the user is locked out', optional: true },
  isEnrolled: { type: 'boolean', description: 'Whether the user can do MFA', optional: true },
  created: { type: 'number', description: 'Creation time (Unix seconds)', optional: true },
  lastLogin: { type: 'number', description: 'Last sign-in (Unix seconds)', optional: true },
  lastDirectorySync: {
    type: 'number',
    description: 'Last directory sync (Unix seconds)',
    optional: true,
  },
  directoryKey: {
    type: 'string',
    description: 'Directory sync that owns the user',
    optional: true,
  },
  notes: { type: 'string', description: 'Notes', optional: true },
  aliases: { type: 'json', description: 'Username aliases by position' },
  customAttributes: { type: 'json', description: 'Custom attributes by name' },
  groups: {
    type: 'array',
    description: 'Groups',
    items: { type: 'object', properties: DUO_GROUP_PROPERTIES },
  },
  phones: {
    type: 'array',
    description: 'Phones',
    items: { type: 'object', properties: DUO_PHONE_PROPERTIES },
  },
  hardwareTokens: {
    type: 'array',
    description: 'Hardware tokens',
    items: {
      type: 'object',
      properties: {
        tokenId: { type: 'string', description: 'Token ID', optional: true },
        type: { type: 'string', description: 'Token type', optional: true },
        serial: { type: 'string', description: 'Serial number', optional: true },
      },
    },
  },
  webauthnCredentials: {
    type: 'array',
    description: 'Security keys and platform authenticators',
    items: {
      type: 'object',
      properties: {
        webauthnKey: { type: 'string', description: 'Credential ID', optional: true },
        name: { type: 'string', description: 'Label', optional: true },
        label: { type: 'string', description: 'Kind of authenticator', optional: true },
        dateAdded: { type: 'number', description: 'Added (Unix seconds)', optional: true },
        dateLastUsed: { type: 'number', description: 'Last used (Unix seconds)', optional: true },
      },
    },
  },
} as const satisfies DuoProperties

export const DUO_BYPASS_CODE_PROPERTIES = {
  bypassCodeId: { type: 'string', description: 'Bypass code ID' },
  adminEmail: { type: 'string', description: 'Admin who created it', optional: true },
  created: { type: 'number', description: 'Created (Unix seconds)', optional: true },
  expiration: {
    type: 'number',
    description: 'Expires (Unix seconds), or null when it never does',
    optional: true,
  },
  reuseCount: {
    type: 'number',
    description: 'Uses left, or null when unlimited',
    optional: true,
  },
  userId: { type: 'string', description: 'User ID, when listing every user', optional: true },
  username: { type: 'string', description: 'Username, when listing every user', optional: true },
} as const satisfies DuoProperties

export const DUO_PAGE_OUTPUTS = {
  nextOffset: {
    type: 'number',
    description: 'Offset of the next page, or null on the last page',
    optional: true,
  },
  totalObjects: {
    type: 'number',
    description: 'Total matching records, when Duo reports it',
    optional: true,
  },
} as const satisfies DuoProperties

const VERIFIED_OUTPUT = {
  type: 'boolean',
  description:
    'True only when the person really approved. False for a denial, a timeout, a skip or bypass, and anything Duo reports that is not a clear approval',
} as const satisfies OutputProperty

/**
 * Outputs of a passcode check. It never reports `verified`: Duo accepts a bypass code as a
 * passcode without saying so, and an admin or an agent can hold one.
 */
export const DUO_PASSCODE_OUTPUTS = {
  accepted: {
    type: 'boolean',
    description:
      'Whether Duo accepted the passcode, which may have been a bypass code. Not proof that the person approved',
  },
  checked: {
    type: 'boolean',
    description: 'Whether the passcode was checked. False when Duo would skip or refuse the person',
  },
  result: {
    type: 'string',
    description: 'allow or deny from Duo, or not_prompted when Duo would not ask the person',
  },
  status: { type: 'string', description: 'Detail from Duo', optional: true },
  statusMessage: { type: 'string', description: 'Readable detail from Duo', optional: true },
} as const satisfies DuoProperties

/** Outputs of a push or phone call sent through the Auth API. */
export const DUO_CONFIRMATION_OUTPUTS = {
  verified: VERIFIED_OUTPUT,
  prompted: {
    type: 'boolean',
    description: 'Whether Duo was asked to check the person. False when Duo would skip or refuse',
  },
  result: {
    type: 'string',
    description:
      'allow, deny, or waiting from Duo; not_prompted when Duo would not ask the person; verified_push_required when they must type a code',
  },
  status: {
    type: 'string',
    description: "Detail from Duo (such as timeout or fraud), or Duo's pre-check answer",
    optional: true,
  },
  statusMessage: { type: 'string', description: 'Readable detail from Duo', optional: true },
  txid: {
    type: 'string',
    description: 'Transaction to check with Get Push Status, when not waiting',
    optional: true,
  },
  verificationCode: {
    type: 'string',
    description: 'Code to show the person, who types it into Duo Mobile (Verified Duo Push)',
    optional: true,
  },
} as const satisfies DuoProperties

/** Outputs of the operations that read how an earlier prompt ended. */
export const DUO_OUTCOME_OUTPUTS = {
  verified: VERIFIED_OUTPUT,
  result: { type: 'string', description: 'Result from Duo' },
} as const satisfies DuoProperties

export const DUO_LOG_PAGE_OUTPUTS = {
  nextOffset: {
    type: 'string',
    description: 'Pass as Next Offset to read the next page, or null on the last page',
    optional: true,
  },
  totalObjects: {
    type: 'number',
    description: 'Total matching events, when Duo reports it',
    optional: true,
  },
} as const satisfies DuoProperties
