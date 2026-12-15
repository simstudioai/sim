import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import type {
  JumpCloudApplicationIdParams,
  JumpCloudAuthParams,
  JumpCloudPageParams,
  JumpCloudUserActionResponse,
  JumpCloudUserFields,
  JumpCloudUserIdParams,
} from '@/tools/jumpcloud/types'
import { defineCredentialRegions } from '@/tools/shared/credential-regions'
import type { OutputProperty, ToolConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/**
 * JumpCloud's three hosting regions. The v1 and v2 directory APIs answer on the console host;
 * Directory Insights answers on the matching `api` host. An API key only works in its own region.
 * https://docs.jumpcloud.com/api/1.0/index.yaml (servers)
 */
export const JUMPCLOUD_REGIONS = defineCredentialRegions({
  service: 'JumpCloud',
  noun: 'region',
  regions: {
    us: { origin: 'https://console.jumpcloud.com', label: 'US (console.jumpcloud.com)' },
    eu: { origin: 'https://console.eu.jumpcloud.com', label: 'EU (console.eu.jumpcloud.com)' },
    in: { origin: 'https://console.in.jumpcloud.com', label: 'India (console.in.jumpcloud.com)' },
  },
  defaultRegion: 'us',
  basePath: '/api',
})

/** Directory Insights host of each region, from the Insights OpenAPI `servers` list. */
const JUMPCLOUD_INSIGHTS_ORIGINS: Record<typeof JUMPCLOUD_REGIONS.defaultRegion, string> = {
  us: 'https://api.jumpcloud.com',
  eu: 'https://api.eu.jumpcloud.com',
  in: 'https://api.in.jumpcloud.com',
}

/** JumpCloud IDs are opaque alphanumeric ids; anything else could inject a header or name no object. */
const JUMPCLOUD_ID = /^[A-Za-z0-9]{1,64}$/

/** Returns the organization ID trimmed, or undefined when none is set; refuses anything else. */
export function normalizeJumpCloudOrgId(value: string | undefined): string | undefined {
  const orgId = value?.trim()
  if (!orgId) return undefined
  if (!JUMPCLOUD_ID.test(orgId)) throw new Error('Invalid JumpCloud organization ID')
  return orgId
}

export const JUMPCLOUD_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'JumpCloud API key resolved from the selected credential',
  },
  domain: JUMPCLOUD_REGIONS.param,
  providerWorkspaceId: {
    type: 'string',
    required: false,
    visibility: 'hidden',
    description: 'JumpCloud organization ID bound to the selected credential, sent as x-org-id',
  },
} as const satisfies ToolConfig['params']

export const JUMPCLOUD_OAUTH = {
  required: true,
  provider: 'jumpcloud',
  credentialKind: 'service-account',
  authoritativeParams: ['domain', 'providerWorkspaceId'],
} as const

export const JUMPCLOUD_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
  sensitiveHeaders: ['x-api-key', 'x-org-id'],
} as const satisfies HttpRedirectPolicy

/**
 * Retry for read tools only, the POST searches included; writes never retry. Kept short because
 * JumpCloud may block an IP it sees hammering the API.
 */
export const JUMPCLOUD_READ_RETRY = {
  enabled: true,
  maxRetries: 2,
  initialDelayMs: 1000,
  maxDelayMs: 10000,
} as const

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

/** An RFC 3339 date-time (`2026-01-01T00:00:00Z`), trimmed, or undefined when blank. */
export function jumpcloudDateTime(value: unknown, name: string): string | undefined {
  const time = typeof value === 'string' ? value.trim() : ''
  if (!time) return undefined
  if (!RFC3339.test(time) || Number.isNaN(Date.parse(time))) {
    throw new Error(`${name} must be an RFC 3339 date-time, such as 2026-01-01T00:00:00Z`)
  }
  return time
}

/** Headers every JumpCloud request sends: the API key, and the organization when one is bound. */
export function jumpcloudHeaders(params: JumpCloudAuthParams): Record<string, string> {
  const headers: Record<string, string> = {
    'x-api-key': params.accessToken,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  const orgId = normalizeJumpCloudOrgId(params.providerWorkspaceId)
  if (orgId) headers['x-org-id'] = orgId
  return headers
}

type QueryValue = string | number | undefined

function buildUrl(base: string, path: string, query: Record<string, QueryValue>): string {
  const url = new URL(`${base}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/** A v1 directory API URL (`/api/...`) on the credential's region. Callers encode path ids. */
export function jumpcloudV1Url(
  params: JumpCloudAuthParams,
  path: string,
  query: Record<string, QueryValue> = {}
): string {
  return buildUrl(JUMPCLOUD_REGIONS.apiBase(params.domain || undefined), path, query)
}

/** A v2 directory API URL (`/api/v2/...`) on the credential's region. Callers encode path ids. */
export function jumpcloudV2Url(
  params: JumpCloudAuthParams,
  path: string,
  query: Record<string, QueryValue> = {}
): string {
  return buildUrl(`${JUMPCLOUD_REGIONS.apiBase(params.domain || undefined)}/v2`, path, query)
}

/** The Directory Insights events URL on the credential's region. */
export function jumpcloudInsightsEventsUrl(params: JumpCloudAuthParams): string {
  const region = params.domain || JUMPCLOUD_REGIONS.defaultRegion
  if (!JUMPCLOUD_REGIONS.has(region)) throw new Error(`Unknown JumpCloud region: ${region}`)
  return `${JUMPCLOUD_INSIGHTS_ORIGINS[region]}/insights/directory/v1/events`
}

/** An optional whole number within bounds, or undefined when blank; `name` leads the error. */
export function jumpcloudInteger(
  value: unknown,
  name: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `of at least ${min}` : `from ${min} to ${max}`
    throw new Error(`${name} must be a whole number ${range}`)
  }
  return number
}

/** Paging query of a directory list: JumpCloud accepts 1 to 100 and defaults to 10 when omitted. */
export function jumpcloudPageQuery(params: JumpCloudPageParams) {
  return {
    limit: jumpcloudInteger(params.limit, 'Limit', 1, 100),
    skip: jumpcloudInteger(params.skip, 'Skip', 0),
  }
}

/** Parses a JSON object or array passed as text or as a value. */
export function parseJumpCloudJson(value: unknown, name: string): unknown {
  if (value === undefined || value === null || value === '') return undefined
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(`${name} must be valid JSON`)
    }
  }
  if (!isRecordLike(parsed) && !Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON object or array`)
  }
  return parsed
}

/** Splits a comma-separated list (or takes an array), dropping empty entries. */
export function jumpcloudList(value: unknown): string[] {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  return items.map((item) => String(item).trim()).filter(Boolean)
}

/**
 * The body of a v1 `/search/*` request: an exact-match `filter` and/or a partial-text
 * `searchFilter` over the named fields.
 */
export function jumpcloudSearchBody(
  params: { filter?: unknown; searchTerm?: string; searchFields?: unknown },
  defaultSearchFields: string[]
): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const filter = parseJumpCloudJson(params.filter, 'Filter')
  if (filter !== undefined) body.filter = filter
  const searchTerm = typeof params.searchTerm === 'string' ? params.searchTerm.trim() : ''
  if (searchTerm) {
    const fields = jumpcloudList(params.searchFields)
    body.searchFilter = {
      searchTerm,
      fields: fields.length > 0 ? fields : defaultSearchFields,
    }
  }
  return body
}

/** A JumpCloud system user, keeping the fields IT teams read and leaving out keys and secrets. */
export function mapJumpCloudUser(value: unknown) {
  const user = toRecord(value)
  return {
    id: toStringOrNull(user._id),
    username: toStringOrNull(user.username),
    email: toStringOrNull(user.email),
    firstname: toStringOrNull(user.firstname),
    lastname: toStringOrNull(user.lastname),
    displayname: toStringOrNull(user.displayname),
    state: toStringOrNull(user.state),
    activated: toBooleanOrNull(user.activated),
    suspended: toBooleanOrNull(user.suspended),
    accountLocked: toBooleanOrNull(user.account_locked),
    passwordExpired: toBooleanOrNull(user.password_expired),
    passwordExpirationDate: toStringOrNull(user.password_expiration_date),
    mfaStatus: toStringOrNull(toRecord(user.mfaEnrollment).overallStatus),
    totpEnabled: toBooleanOrNull(user.totp_enabled),
    department: toStringOrNull(user.department),
    jobTitle: toStringOrNull(user.jobTitle),
    employeeIdentifier: toStringOrNull(user.employeeIdentifier),
    company: toStringOrNull(user.company),
    location: toStringOrNull(user.location),
    manager: toStringOrNull(user.manager),
    created: toStringOrNull(user.created),
  }
}

export type JumpCloudUser = ReturnType<typeof mapJumpCloudUser>

export const JUMPCLOUD_USER_PROPERTIES = {
  id: { type: 'string', description: 'User ID', nullable: true },
  username: { type: 'string', description: 'Username', nullable: true },
  email: { type: 'string', description: 'Primary email address', nullable: true },
  firstname: { type: 'string', description: 'First name', nullable: true },
  lastname: { type: 'string', description: 'Last name', nullable: true },
  displayname: { type: 'string', description: 'Display name', nullable: true },
  state: {
    type: 'string',
    description: 'Account state: STAGED, ACTIVATED, or SUSPENDED',
    nullable: true,
  },
  activated: { type: 'boolean', description: 'Whether the user is activated', nullable: true },
  suspended: { type: 'boolean', description: 'Whether the user is suspended', nullable: true },
  accountLocked: {
    type: 'boolean',
    description: 'Whether the account is locked after failed logins',
    nullable: true,
  },
  passwordExpired: {
    type: 'boolean',
    description: 'Whether the password has expired',
    nullable: true,
  },
  passwordExpirationDate: {
    type: 'string',
    description: 'When the password expires',
    nullable: true,
  },
  mfaStatus: {
    type: 'string',
    description: 'Overall MFA enrollment status, such as ENROLLED or NOT_ENROLLED',
    nullable: true,
  },
  totpEnabled: { type: 'boolean', description: 'Whether TOTP MFA is enabled', nullable: true },
  department: { type: 'string', description: 'Department', nullable: true },
  jobTitle: { type: 'string', description: 'Job title', nullable: true },
  employeeIdentifier: { type: 'string', description: 'Employee ID', nullable: true },
  company: { type: 'string', description: 'Company', nullable: true },
  location: { type: 'string', description: 'Location', nullable: true },
  manager: { type: 'string', description: "Manager's user ID", nullable: true },
  created: { type: 'string', description: 'When the user was created', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** A JumpCloud device (system). Disk encryption is reported as flags only, never the key. */
export function mapJumpCloudDevice(value: unknown) {
  const device = toRecord(value)
  const fde = toRecord(device.fde)
  return {
    id: toStringOrNull(device._id),
    displayName: toStringOrNull(device.displayName),
    hostname: toStringOrNull(device.hostname),
    serialNumber: toStringOrNull(device.serialNumber),
    os: toStringOrNull(device.os),
    osFamily: toStringOrNull(device.osFamily),
    version: toStringOrNull(device.version),
    arch: toStringOrNull(device.arch),
    active: toBooleanOrNull(device.active),
    lastContact: toStringOrNull(device.lastContact),
    agentVersion: toStringOrNull(device.agentVersion),
    primaryUserId: toStringOrNull(toRecord(device.primarySystemUser).id),
    fdeActive: toBooleanOrNull(fde.active),
    fdeKeyPresent: toBooleanOrNull(fde.keyPresent),
    mdmVendor: toStringOrNull(toRecord(device.mdm).vendor),
    created: toStringOrNull(device.created),
  }
}

export type JumpCloudDevice = ReturnType<typeof mapJumpCloudDevice>

export const JUMPCLOUD_DEVICE_PROPERTIES = {
  id: { type: 'string', description: 'Device (system) ID', nullable: true },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  hostname: { type: 'string', description: 'Hostname', nullable: true },
  serialNumber: { type: 'string', description: 'Serial number', nullable: true },
  os: { type: 'string', description: 'Operating system', nullable: true },
  osFamily: { type: 'string', description: 'OS family, such as windows or darwin', nullable: true },
  version: { type: 'string', description: 'OS version', nullable: true },
  arch: { type: 'string', description: 'CPU architecture', nullable: true },
  active: {
    type: 'boolean',
    description: 'Whether the agent is connected right now',
    nullable: true,
  },
  lastContact: {
    type: 'string',
    description: 'When the agent last checked in',
    nullable: true,
  },
  agentVersion: { type: 'string', description: 'JumpCloud agent version', nullable: true },
  primaryUserId: { type: 'string', description: "Primary user's ID", nullable: true },
  fdeActive: {
    type: 'boolean',
    description: 'Whether full disk encryption is on',
    nullable: true,
  },
  fdeKeyPresent: {
    type: 'boolean',
    description: 'Whether JumpCloud holds the recovery key',
    nullable: true,
  },
  mdmVendor: {
    type: 'string',
    description: 'MDM vendor: internal, external, none, or unknown',
    nullable: true,
  },
  created: { type: 'string', description: 'When the device was added', nullable: true },
} as const satisfies Record<string, OutputProperty>

/** A JumpCloud user group. */
export function mapJumpCloudGroup(value: unknown) {
  const group = toRecord(value)
  return {
    id: toStringOrNull(group.id),
    name: toStringOrNull(group.name),
    description: toStringOrNull(group.description),
    email: toStringOrNull(group.email),
    membershipMethod: toStringOrNull(group.membershipMethod),
  }
}

export const JUMPCLOUD_GROUP_PROPERTIES = {
  id: { type: 'string', description: 'Group ID', nullable: true },
  name: { type: 'string', description: 'Group name', nullable: true },
  description: { type: 'string', description: 'Group description', nullable: true },
  email: { type: 'string', description: 'Group email address', nullable: true },
  membershipMethod: {
    type: 'string',
    description: 'NOTSET, STATIC, DYNAMIC_REVIEW_REQUIRED, or DYNAMIC_AUTOMATED',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>

/**
 * One related object from a v2 graph traversal: its id and type, and every path through groups
 * and associations that connects it (each path would have to be removed to cut the link).
 */
export function mapJumpCloudGraphObject(value: unknown) {
  const item = toRecord(value)
  return {
    id: toStringOrNull(item.id),
    type: toStringOrNull(item.type),
    paths: toArray(item.paths).map((path) =>
      toArray(path).map((connection) => {
        const to = toRecord(toRecord(connection).to)
        return { id: toStringOrNull(to.id), type: toStringOrNull(to.type) }
      })
    ),
  }
}

const JUMPCLOUD_GRAPH_OBJECT_PROPERTIES = {
  id: { type: 'string', description: 'Related object ID', nullable: true },
  type: { type: 'string', description: 'Related object type, such as user', nullable: true },
  paths: {
    type: 'array',
    description:
      'Each path from the requested object to this one, as the list of hops (id and type) it passes through. A single hop means a direct link.',
    items: {
      type: 'array',
      description: 'One path: a list of hops, each with an id and type',
    },
  },
} as const satisfies Record<string, OutputProperty>

/** Profile fields a user can be created or updated with, in JumpCloud's own names. */
const JUMPCLOUD_PROFILE_FIELDS = [
  'username',
  'email',
  'firstname',
  'lastname',
  'displayname',
  'department',
  'jobTitle',
  'employeeIdentifier',
  'company',
  'location',
  'manager',
  'alternateEmail',
] as const satisfies readonly (keyof JumpCloudUserFields)[]

/** Tool params for the optional profile fields, shared by Create User and Update User. */
export const JUMPCLOUD_PROFILE_PARAMS = {
  firstname: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'First name',
  },
  lastname: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Last name',
  },
  displayname: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Display name',
  },
  department: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Department',
  },
  jobTitle: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Job title',
  },
  employeeIdentifier: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Employee ID; must be unique in the organization',
  },
  company: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Company',
  },
  location: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Location',
  },
  manager: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: "Manager's JumpCloud user ID",
  },
  alternateEmail: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Alternate email, used for the activation email when the user has no password',
  },
} as const satisfies ToolConfig['params']

/** Copies the profile fields that were set, trimmed, so unset fields are left unchanged. */
export function jumpcloudProfileBody(params: JumpCloudUserFields): Record<string, string> {
  const body: Record<string, string> = {}
  for (const field of JUMPCLOUD_PROFILE_FIELDS) {
    const value = params[field]
    if (typeof value === 'string' && value.trim()) body[field] = value.trim()
  }
  return body
}

export const JUMPCLOUD_USER_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'JumpCloud user ID, as returned by Search Users',
} as const satisfies ToolConfig['params'][string]

export const JUMPCLOUD_USER_ACTION_OUTPUTS = {
  userId: { type: 'string', description: 'The user the action was applied to' },
  success: { type: 'boolean', description: 'Whether JumpCloud accepted the action' },
} as const satisfies Record<string, OutputProperty>

/** Action endpoints answer with a bare string or no body, so acceptance is the whole result. */
export async function jumpcloudUserActionResult(
  _response: Response,
  params?: JumpCloudUserIdParams
): Promise<JumpCloudUserActionResponse> {
  return { success: true, output: { userId: params?.userId.trim() ?? '', success: true } }
}

export const JUMPCLOUD_GROUP_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'User group ID, as returned by List User Groups',
} as const satisfies ToolConfig['params'][string]

export const JUMPCLOUD_DEVICE_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'JumpCloud device (system) ID, as returned by Search Devices',
} as const satisfies ToolConfig['params'][string]

export const JUMPCLOUD_PAGE_PARAMS = {
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page, 1 to 100. Defaults to 10',
  },
  skip: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Number of results to skip, for paging',
  },
} as const satisfies ToolConfig['params']

export const JUMPCLOUD_GRAPH_LIST_OUTPUTS = {
  items: {
    type: 'array',
    description: 'Related objects on this page',
    items: { type: 'json', properties: JUMPCLOUD_GRAPH_OBJECT_PROPERTIES },
  },
  count: {
    type: 'number',
    description: 'Results on this page; when it equals the limit, read the next page with skip',
  },
} as const satisfies Record<string, OutputProperty>

/** Reads a v2 graph traversal page: a bare JSON array of related objects. */
export async function readJumpCloudGraphList(response: Response) {
  const items = toArray(await response.json()).map(mapJumpCloudGraphObject)
  return { success: true, output: { items, count: items.length } }
}

export const JUMPCLOUD_GROUP_MEMBER_PARAMS = {
  groupId: JUMPCLOUD_GROUP_ID_PARAM,
  userId: JUMPCLOUD_USER_ID_PARAM,
} as const satisfies ToolConfig['params']

export const JUMPCLOUD_GROUP_MEMBER_OUTPUTS = {
  groupId: { type: 'string', description: 'The user group' },
  userId: { type: 'string', description: 'The user' },
  success: { type: 'boolean', description: 'Whether JumpCloud accepted the change' },
} as const satisfies Record<string, OutputProperty>

/** A required id sent in a request body, trimmed. */
export function jumpcloudRequiredId(value: unknown, name: string): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) throw new Error(`${name} is required`)
  return id
}

/**
 * The devices a command runs on, from a comma-separated list or a JSON array. Never empty:
 * JumpCloud runs a command sent without a device list on every device bound to it.
 */
export function jumpcloudDeviceIds(value: unknown): string[] {
  const list =
    typeof value === 'string' && value.trim().startsWith('[')
      ? parseJumpCloudJson(value.trim(), 'Device IDs')
      : value
  const deviceIds = [...new Set(jumpcloudList(list))]
  if (deviceIds.length === 0) {
    throw new Error('List at least one device ID; the command is never sent without one')
  }
  if (!deviceIds.every((id) => JUMPCLOUD_ID.test(id))) {
    throw new Error('Device IDs must be JumpCloud device IDs separated by commas')
  }
  return deviceIds
}

export const JUMPCLOUD_DEVICE_ACTION_OUTPUTS = {
  deviceId: { type: 'string', description: 'The device the action was sent to' },
  success: {
    type: 'boolean',
    description: 'Whether JumpCloud accepted the action; an offline device runs it when it returns',
  },
} as const satisfies Record<string, OutputProperty>

/** A JumpCloud SSO application, leaving out its `config` and `sso`, which hold connection settings. */
export function mapJumpCloudApplication(value: unknown) {
  const application = toRecord(value)
  return {
    id: toStringOrNull(application._id),
    name: toStringOrNull(application.name),
    displayName: toStringOrNull(application.displayName),
    displayLabel: toStringOrNull(application.displayLabel),
    description: toStringOrNull(application.description),
    active: toBooleanOrNull(application.active),
    ssoUrl: toStringOrNull(application.ssoUrl),
    created: toStringOrNull(application.created),
  }
}

export const JUMPCLOUD_APPLICATION_PROPERTIES = {
  id: { type: 'string', description: 'Application ID', nullable: true },
  name: { type: 'string', description: 'Application name', nullable: true },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  displayLabel: { type: 'string', description: 'Display label', nullable: true },
  description: { type: 'string', description: 'Application description', nullable: true },
  active: { type: 'boolean', description: 'Whether the application is active', nullable: true },
  ssoUrl: { type: 'string', description: 'Single sign-on URL', nullable: true },
  created: { type: 'string', description: 'When the application was added', nullable: true },
} as const satisfies Record<string, OutputProperty>

export const JUMPCLOUD_APPLICATION_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'JumpCloud application ID, as returned by List Applications',
} as const satisfies ToolConfig['params'][string]

export const JUMPCLOUD_APPLICATION_GROUP_OUTPUTS = {
  applicationId: { type: 'string', description: 'The application' },
  groupId: { type: 'string', description: 'The user group' },
  success: { type: 'boolean', description: 'Whether JumpCloud accepted the change' },
} as const satisfies Record<string, OutputProperty>

export const JUMPCLOUD_APPLICATION_USER_OUTPUTS = {
  applicationId: { type: 'string', description: 'The application' },
  userId: { type: 'string', description: 'The user' },
  success: { type: 'boolean', description: 'Whether JumpCloud accepted the change' },
} as const satisfies Record<string, OutputProperty>

/** The URL that manages an application's direct associations with user groups and users. */
export function jumpcloudApplicationAccessUrl(params: JumpCloudApplicationIdParams): string {
  return jumpcloudV2Url(
    params,
    `/applications/${safeUrlPathSegment(params.applicationId, 'applicationId')}/associations`
  )
}

/**
 * One run of a saved command on one device. The script text (`command`) is left out, as scripts
 * can hold credentials; the output is truncated to 40 characters in search results.
 */
export function mapJumpCloudCommandResult(value: unknown) {
  const result = toRecord(value)
  const response = toRecord(result.response)
  const data = toRecord(response.data)
  return {
    id: toStringOrNull(result._id),
    name: toStringOrNull(result.name),
    deviceId: toStringOrNull(result.systemId),
    deviceName: toStringOrNull(result.system),
    user: toStringOrNull(result.user),
    sudo: toBooleanOrNull(result.sudo),
    exitCode: toNumberOrNull(data.exitCode ?? result.exitCode),
    output: toStringOrNull(data.output),
    error: toStringOrNull(response.error),
    requestTime: toStringOrNull(result.requestTime),
    responseTime: toStringOrNull(result.responseTime),
    workflowId: toStringOrNull(result.workflowId),
    workflowInstanceId: toStringOrNull(result.workflowInstanceId),
  }
}

export const JUMPCLOUD_COMMAND_RESULT_PROPERTIES = {
  id: { type: 'string', description: 'Command result ID', nullable: true },
  name: { type: 'string', description: 'Name of the command', nullable: true },
  deviceId: { type: 'string', description: 'Device the command ran on', nullable: true },
  deviceName: { type: 'string', description: 'Display name of that device', nullable: true },
  user: { type: 'string', description: 'User the command ran as', nullable: true },
  sudo: { type: 'boolean', description: 'Whether it ran with sudo rights', nullable: true },
  exitCode: { type: 'number', description: 'Exit code of the command', nullable: true },
  output: {
    type: 'string',
    description: 'Output of the command; search results hold only its first 40 characters',
    nullable: true,
  },
  error: {
    type: 'string',
    description: 'Error output; search results hold only its first 40 characters',
    nullable: true,
  },
  requestTime: { type: 'string', description: 'When the command was sent', nullable: true },
  responseTime: { type: 'string', description: 'When the command finished', nullable: true },
  workflowId: { type: 'string', description: 'ID of the saved command', nullable: true },
  workflowInstanceId: {
    type: 'string',
    description: 'ID of the run, as Run Command returns it',
    nullable: true,
  },
} as const satisfies Record<string, OutputProperty>
