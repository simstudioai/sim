import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { stripTrailingSlashes } from '@sim/utils/string'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { isSensitiveKey } from '@/lib/core/security/redaction'
import type { IruAuthParams, IruVulnerabilityPageParams } from '@/tools/iru/types'
import type { OutputProperty, ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * Tenant API hosts Iru documents: `<subdomain>.api.kandji.io` (US), `<subdomain>.api.eu.kandji.io`
 * (EU), and the `<subdomain>.api.iru.com` alias its brand update says migrated tenants may use
 * (https://docs.iru.com/en/iru/platform-overview/iru-brand-update).
 */
const IRU_DOMAIN_PATTERN =
  /^[a-z0-9][a-z0-9-]*\.(api\.kandji\.io|api\.eu\.kandji\.io|api\.iru\.com)$/

/**
 * Normalizes what a user pastes as the Iru API URL (`https://acme.api.kandji.io/api/v1/`) to the
 * bare lowercase host every request is built on, refusing any host outside Iru's tenant API
 * domains so a credential can never point requests elsewhere.
 */
export function normalizeIruDomain(raw: string): string {
  const host = stripTrailingSlashes(
    raw
      .trim()
      .toLowerCase()
      .replace(/^https:\/\//, '')
  ).replace(/\/api\/v1$/, '')
  if (!IRU_DOMAIN_PATTERN.test(host)) {
    throw new Error(
      'Enter your Iru API URL from Access > API tokens, such as https://acme.api.kandji.io'
    )
  }
  return host
}

export const IRU_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'API token resolved from the selected Iru credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Iru tenant API host bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const IRU_DEVICE_ID_PARAM = {
  deviceId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Iru device ID, as returned by List Devices',
  },
} as const satisfies ToolConfig['params']

/** A confirmation only a person can give. Each action has its own, so none carries over. */
export function iruConfirmParam(description: string) {
  return {
    type: 'boolean',
    required: true,
    visibility: 'user-only',
    requiresHumanConfirmation: true,
    description,
  } as const satisfies ToolConfig['params'][string]
}

/** Refuses a disruptive action, before any request, unless its own confirmation is on. */
export function requireIruConfirmation(confirmed: unknown, action: string): void {
  if (confirmed !== true) throw new Error(`Confirm that you want to ${action} before running this`)
}

export const IRU_OAUTH = {
  required: true,
  provider: 'iru',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
} as const

export const IRU_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
} as const satisfies HttpRedirectPolicy

/** Reads retry on rate limits and transient failures. */
export const IRU_READ_RETRY = {
  enabled: true,
  maxRetries: 2,
  initialDelayMs: 1000,
  maxDelayMs: 10000,
  retryIdempotentOnly: true,
} as const

export function iruHeaders(params: { accessToken: string }): Record<string, string> {
  return {
    Authorization: `Bearer ${params.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

type IruQueryValue = string | number | boolean | undefined | null

/** Builds a `/api/v1` URL on the credential's verified host, skipping blank query values. */
export function iruUrl(
  params: Pick<IruAuthParams, 'domain'>,
  path: string,
  query: Record<string, IruQueryValue> = {}
): string {
  const url = new URL(`https://${normalizeIruDomain(params.domain)}/api/v1${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    const text = typeof value === 'string' ? value.trim() : String(value)
    if (text) url.searchParams.set(key, text)
  }
  return url.toString()
}

/** `/devices/{deviceId}` plus an optional fixed child path, with the ID kept to one segment. */
export function iruDevicePath(deviceId: string, child?: string): string {
  const id = safeUrlPathSegment(deviceId, 'deviceId')
  return child ? `/devices/${id}/${child}` : `/devices/${id}`
}

/** A page size left blank stays unset; `maximum` is given only where Iru documents one. */
export function iruLimit(value: unknown, maximum?: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1 || (maximum !== undefined && limit > maximum)) {
    throw new Error(
      maximum === undefined
        ? 'Limit must be a whole number of 1 or more'
        : `Limit must be an integer between 1 and ${maximum}`
    )
  }
  return limit
}

export function iruOffset(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const offset = Number(value)
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error('Offset must be a whole number of 0 or more')
  }
  return offset
}

/**
 * Reads only the `cursor` value from a `next` link. Iru's documented links can name a host other
 * than the API host, so a link is never followed, only its cursor passed back on the next call.
 */
export function iruNextCursor(next: unknown): string | null {
  const link = toStringOrNull(next)
  if (!link) return null
  try {
    return new URL(link).searchParams.get('cursor') || null
  } catch {
    return null
  }
}

/** A page number left blank stays unset, which Iru reads as the first page. */
function iruPageNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const page = Number(value)
  if (!Number.isInteger(page) || page < 1)
    throw new Error('Page must be a whole number of 1 or more')
  return page
}

/** Passes on a JSON filter given as text or as an object, refusing anything else before sending. */
function iruJsonFilter(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  try {
    if (isRecordLike(JSON.parse(text))) return text
  } catch {}
  throw new Error('Filter must be a JSON object, such as {"severity":{"in":["High"]}}')
}

/** Short names that only count as a whole word, so `mapping` and `shipping` stay. */
const IRU_SECRET_WORD = /(^|_)(pins?\d*|prk)(_|$)/

/**
 * Names, without separators, that hold a device secret: an unlock PIN, a passcode, a FileVault or
 * recovery key, an Activation Lock bypass code (`albc`), or an enrollment code. Iru's API calls the
 * FileVault recovery key a bare `key`, and a changed enrollment code a bare `code`.
 */
const IRU_SECRET_NAME =
  /^(key|code)$|albc|passcode|pincode|(unlock|lock|device|erase|wipe|firmware)pin|(recovery|filevault|fv2?|escrow(ed)?|bitlocker)key|(bypass|enrollment|unlock|recovery)code/

function isIruSecretKey(key: string): boolean {
  const words = key
    .replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$3_$2')
    .replace(/[^A-Za-z\d]+/g, '_')
    .toLowerCase()
  return (
    IRU_SECRET_WORD.test(words) ||
    IRU_SECRET_NAME.test(words.replaceAll('_', '')) ||
    isSensitiveKey(key)
  )
}

/**
 * Drops device secrets, at any depth, from a record Iru returns without documenting its fields. A
 * flag such as `has_passcode` stays, since a boolean or null holds no secret.
 */
export function withoutIruSecrets(value: unknown): Record<string, unknown> | null {
  return isRecordLike(value) ? (dropSecrets(value) as Record<string, unknown>) : null
}

function dropSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropSecrets)
  if (!isRecordLike(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, held]) => held === null || typeof held === 'boolean' || !isIruSecretKey(key))
      .map(([key, held]) => [key, dropSecrets(held)])
  )
}

/** Iru reports a blank value as `""`; outputs report it as null. */
export function textOrNull(value: unknown): string | null {
  return toStringOrNull(value) || null
}

/** A device's `user` is `""` when nobody is assigned, otherwise the assigned directory user. */
function mapAssignedUser(value: unknown) {
  if (!isRecordLike(value)) return null
  return {
    id: textOrNull(value.id),
    name: textOrNull(value.name),
    email: textOrNull(value.email),
    isArchived: toBooleanOrNull(value.is_archived),
  }
}

export function mapIruDevice(value: unknown) {
  const data = toRecord(value)
  return {
    deviceId: textOrNull(data.device_id),
    deviceName: textOrNull(data.device_name),
    model: textOrNull(data.model),
    serialNumber: textOrNull(data.serial_number),
    platform: textOrNull(data.platform),
    osVersion: textOrNull(data.os_version),
    lastCheckIn: textOrNull(data.last_check_in),
    user: mapAssignedUser(data.user),
    assetTag: textOrNull(data.asset_tag),
    blueprintId: textOrNull(data.blueprint_id),
    blueprintName: textOrNull(data.blueprint_name),
    mdmEnabled: toBooleanOrNull(data.mdm_enabled),
    agentInstalled: toBooleanOrNull(data.agent_installed),
    agentVersion: textOrNull(data.agent_version),
    isMissing: toBooleanOrNull(data.is_missing),
    isRemoved: toBooleanOrNull(data.is_removed),
    firstEnrollment: textOrNull(data.first_enrollment),
    lastEnrollment: textOrNull(data.last_enrollment),
    lostModeStatus: textOrNull(data.lost_mode_status),
    tags: toArray(data.tags).filter((tag): tag is string => typeof tag === 'string'),
  }
}

export const IRU_DEVICE_PROPERTIES = {
  deviceId: { type: 'string', description: 'Iru device ID', nullable: true },
  deviceName: { type: 'string', description: 'Device name', nullable: true },
  model: { type: 'string', description: 'Hardware model', nullable: true },
  serialNumber: { type: 'string', description: 'Serial number', nullable: true },
  platform: {
    type: 'string',
    description: 'Mac, iPhone, iPad, AppleTV, Windows, or Android',
    nullable: true,
  },
  osVersion: { type: 'string', description: 'Operating system version', nullable: true },
  lastCheckIn: { type: 'string', description: 'Last agent check-in time', nullable: true },
  user: {
    type: 'json',
    description: 'Assigned directory user, or null when nobody is assigned',
    nullable: true,
    properties: {
      id: { type: 'string', description: 'User ID', nullable: true },
      name: { type: 'string', description: 'User name', nullable: true },
      email: { type: 'string', description: 'User email', nullable: true },
      isArchived: { type: 'boolean', description: 'Whether the user is archived', nullable: true },
    },
  },
  assetTag: { type: 'string', description: 'Asset tag', nullable: true },
  blueprintId: { type: 'string', description: 'Assigned blueprint ID', nullable: true },
  blueprintName: { type: 'string', description: 'Assigned blueprint name', nullable: true },
  mdmEnabled: { type: 'boolean', description: 'Whether MDM is enabled', nullable: true },
  agentInstalled: {
    type: 'boolean',
    description: 'Whether the Iru agent is installed',
    nullable: true,
  },
  agentVersion: { type: 'string', description: 'Iru agent version', nullable: true },
  isMissing: {
    type: 'boolean',
    description: 'Whether the device is marked missing',
    nullable: true,
  },
  isRemoved: {
    type: 'boolean',
    description: 'Whether the device was removed from Iru',
    nullable: true,
  },
  firstEnrollment: { type: 'string', description: 'First enrollment time', nullable: true },
  lastEnrollment: { type: 'string', description: 'Latest enrollment time', nullable: true },
  lostModeStatus: {
    type: 'string',
    description: 'Lost Mode status (iPhone and iPad only)',
    nullable: true,
  },
  tags: { type: 'array', description: 'Tag names', items: { type: 'string' } },
} as const satisfies Record<string, OutputProperty>

export function mapIruUser(value: unknown) {
  const data = toRecord(value)
  const integration = toRecordOrNull(data.integration)
  return {
    id: textOrNull(data.id),
    name: textOrNull(data.name),
    email: textOrNull(data.email),
    department: textOrNull(data.department),
    jobTitle: textOrNull(data.job_title),
    active: toBooleanOrNull(data.active),
    archived: toBooleanOrNull(data.archived),
    deviceCount: toNumberOrNull(data.device_count),
    createdAt: textOrNull(data.created_at),
    updatedAt: textOrNull(data.updated_at),
    integration: integration
      ? {
          id: textOrNull(integration.uuid),
          name: textOrNull(integration.name),
          type: textOrNull(integration.type),
        }
      : null,
  }
}

export const IRU_USER_PROPERTIES = {
  id: { type: 'string', description: 'User ID', nullable: true },
  name: { type: 'string', description: 'User name', nullable: true },
  email: { type: 'string', description: 'User email', nullable: true },
  department: { type: 'string', description: 'Department', nullable: true },
  jobTitle: { type: 'string', description: 'Job title', nullable: true },
  active: { type: 'boolean', description: 'Whether the user is active', nullable: true },
  archived: { type: 'boolean', description: 'Whether the user is archived', nullable: true },
  deviceCount: {
    type: 'number',
    description: 'Number of devices assigned to the user',
    nullable: true,
  },
  createdAt: { type: 'string', description: 'When the user was created', nullable: true },
  updatedAt: { type: 'string', description: 'When the user was last updated', nullable: true },
  integration: {
    type: 'json',
    description: 'Directory integration the user comes from',
    nullable: true,
    properties: {
      id: { type: 'string', description: 'Integration UUID', nullable: true },
      name: { type: 'string', description: 'Integration name', nullable: true },
      type: { type: 'string', description: 'Directory type, such as office365', nullable: true },
    },
  },
} as const satisfies Record<string, OutputProperty>

/** Blueprint enrollment codes are left out: they would let anyone enroll a device. */
export function mapIruBlueprint(value: unknown) {
  const data = toRecord(value)
  return {
    id: textOrNull(data.id),
    name: textOrNull(data.name),
    description: textOrNull(data.description),
    type: textOrNull(data.type),
    deviceCount: toNumberOrNull(data.computers_count),
  }
}

export const IRU_BLUEPRINT_PROPERTIES = {
  id: { type: 'string', description: 'Blueprint ID', nullable: true },
  name: { type: 'string', description: 'Blueprint name', nullable: true },
  description: { type: 'string', description: 'Blueprint description', nullable: true },
  type: { type: 'string', description: 'Blueprint type: classic or map', nullable: true },
  deviceCount: {
    type: 'number',
    description: 'Number of devices on the blueprint',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

/** Reads a paged `{count, next, results}` envelope, as activity, commands, and blueprints return. */
export function readIruPage(value: unknown): {
  results: unknown[]
  count: number | null
  hasMore: boolean
} {
  const data = toRecord(value)
  if (!Array.isArray(data.results)) throw new Error('Iru returned an unexpected list')
  return {
    results: data.results,
    count: toNumberOrNull(data.count),
    hasMore: Boolean(toStringOrNull(data.next)),
  }
}

/** Vulnerability lists are numbered pages, at most 50 records each. */
const MAX_VULNERABILITIES_PER_PAGE = 50

export function iruVulnerabilityQuery(params: IruVulnerabilityPageParams) {
  return {
    filter: iruJsonFilter(params.vulnerabilityFilter),
    sort_by: params.vulnerabilitySort,
    page: iruPageNumber(params.page),
    size: iruLimit(params.limit, MAX_VULNERABILITIES_PER_PAGE) ?? MAX_VULNERABILITIES_PER_PAGE,
  }
}

/** Reads a `{total, results}` page; `total` against the page asked for says whether more follow. */
export function readIruVulnerabilityPage(
  value: unknown,
  params: IruVulnerabilityPageParams | undefined
): { results: unknown[]; count: number | null; hasMore: boolean } {
  const data = toRecord(value)
  if (!Array.isArray(data.results)) throw new Error('Iru returned an unexpected list')
  const { page = 1, size } = iruVulnerabilityQuery(params ?? {})
  const count = toNumberOrNull(data.total)
  return { results: data.results, count, hasMore: count !== null && page * size < count }
}

export const IRU_VULNERABILITY_PAGE_PARAMS = {
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: `Results per page, 1 to ${MAX_VULNERABILITIES_PER_PAGE} (default ${MAX_VULNERABILITIES_PER_PAGE})`,
  },
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page number, starting at 1',
  },
} as const satisfies ToolConfig['params']

/** The fields a vulnerability has both in the list and on its own. */
export function mapIruVulnerability(data: Record<string, unknown>) {
  return {
    cveId: textOrNull(data.cve_id),
    severity: textOrNull(data.severity),
    cvssScore: toNumberOrNull(data.cvss_score),
    kevScore: toNumberOrNull(data.kev_score),
    cveLink: textOrNull(data.cve_link),
    firstDetectionDate: textOrNull(data.first_detection_date),
    latestDetectionDate: textOrNull(data.latest_detection_date),
    deviceCount: toNumberOrNull(data.device_count),
  }
}

export const IRU_VULNERABILITY_PROPERTIES = {
  cveId: { type: 'string', description: 'CVE ID', nullable: true },
  severity: { type: 'string', description: 'Severity, such as High', nullable: true },
  cvssScore: { type: 'number', description: 'CVSS score', nullable: true },
  kevScore: { type: 'number', description: 'KEV score Iru reports', nullable: true },
  cveLink: { type: 'string', description: 'Link to the CVE record', nullable: true },
  firstDetectionDate: { type: 'string', description: 'When it was first detected', nullable: true },
  latestDetectionDate: { type: 'string', description: 'When it was last detected', nullable: true },
  deviceCount: { type: 'number', description: 'Number of affected devices', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const IRU_ACTION_OUTPUTS = {
  accepted: {
    type: 'boolean',
    description: 'Iru accepted the command; this does not confirm the device ran it',
  },
} as const satisfies Record<string, OutputProperty>
