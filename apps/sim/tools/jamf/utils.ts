import { toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isValidUuid } from '@sim/utils/id'
import { filterUndefined, isRecordLike, omit, toRecord } from '@sim/utils/object'
import { normalizeJamfInstanceUrl } from '@/lib/jamf/instance-url'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'

const MAX_PAGE_SIZE = 1000
const MAX_LIST_ENTRIES = 500

export const jamfOAuth = {
  required: true,
  provider: 'jamf',
  credentialKind: 'service-account',
  authoritativeParams: ['instanceUrl'],
} as const

export const jamfAuthParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Access token resolved from the selected Jamf Pro credential',
  },
  instanceUrl: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Jamf Pro URL bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const jamfPageParams = {
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Zero-based page number (default 0)',
  },
  pageSize: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page, from 1 to 1000 (default 100)',
  },
} as const satisfies ToolConfig['params']

export const JAMF_PATCH_TITLE_ID_PARAM = {
  titleId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Patch title configuration ID (a number) from List Patch Titles',
  },
} as const satisfies ToolConfig['params']

export const JAMF_PATCH_POLICY_ID_PARAM = {
  patchPolicyId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Patch policy ID (a number) from List Patch Policies',
  },
} as const satisfies ToolConfig['params']

/** The inventory fields both update tools can change. */
export const jamfDeviceFieldParams = {
  name: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'New device name',
  },
  assetTag: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Asset tag',
  },
  siteId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Site ID to move the device to',
  },
  username: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Assigned username',
  },
  realName: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Full name of the assigned person',
  },
  email: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Email of the assigned person',
  },
  position: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Job title of the assigned person',
  },
  phone: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Phone number of the assigned person',
  },
  departmentId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Department ID',
  },
  buildingId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Building ID',
  },
  room: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Room',
  },
} as const satisfies ToolConfig['params']

/** One confirmation per kind of action, so one left on for a milder action never carries over. */
export const jamfConfirmParam = {
  confirmAction: {
    type: 'boolean',
    required: true,
    visibility: 'user-only',
    requiresHumanConfirmation: true,
    description: 'Explicit user confirmation to run this action on the device',
  },
} as const satisfies ToolConfig['params']

export const jamfConfirmLockParam = {
  confirmLock: {
    type: 'boolean',
    required: true,
    visibility: 'user-only',
    requiresHumanConfirmation: true,
    description: 'Explicit user confirmation to lock the device',
  },
} as const satisfies ToolConfig['params']

export const jamfConfirmUnmanageParam = {
  confirmUnmanage: {
    type: 'boolean',
    required: true,
    visibility: 'user-only',
    requiresHumanConfirmation: true,
    description: 'Explicit user confirmation to stop managing the device',
  },
} as const satisfies ToolConfig['params']

export const jamfConfirmEraseParam = {
  confirmErase: {
    type: 'boolean',
    required: true,
    visibility: 'user-only',
    requiresHumanConfirmation: true,
    description: 'Explicit user confirmation to permanently erase the device',
  },
} as const satisfies ToolConfig['params']

const redirectPolicy = () =>
  ({ mode: 'standard', sendCredentialsOnCrossOriginRedirect: false }) as const

const JAMF_READ_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

function jamfHeaders(params: { accessToken: string }): Record<string, string> {
  return {
    Authorization: `Bearer ${params.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

export const jamfReadRequest = {
  headers: jamfHeaders,
  retry: JAMF_READ_RETRY,
  redirectPolicy,
} as const

/** Request settings for writes, which are never retried. */
export const jamfWriteRequest = {
  headers: jamfHeaders,
  retry: { enabled: false },
  redirectPolicy,
} as const

/** The Classic API takes XML on writes. */
export const jamfXmlWriteRequest = {
  ...jamfWriteRequest,
  headers: (params: { accessToken: string }) => ({
    Authorization: `Bearer ${params.accessToken}`,
    Accept: 'application/xml',
    'Content-Type': 'application/xml',
  }),
} as const

type JamfQuery = Record<string, string | number | readonly string[] | undefined>

/** Builds a URL on the Jamf Pro API (`api`) or the Classic API (`JSSResource`). */
export function jamfUrl(
  instanceUrl: string,
  api: 'api' | 'JSSResource',
  path: string,
  query: JamfQuery = {}
): string {
  const url = new URL(`${normalizeJamfInstanceUrl(instanceUrl)}/${api}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    for (const entry of Array.isArray(value) ? value : [value]) {
      url.searchParams.append(key, String(entry))
    }
  }
  return url.toString()
}

/** Jamf record IDs are positive integers; validated before they reach a path or an XML body. */
export function jamfId(value: unknown, name: string): string {
  const id = String(value ?? '').trim()
  if (!/^[1-9]\d{0,17}$/.test(id)) throw new Error(`${name} must be a Jamf Pro ID (a number)`)
  return id
}

/** A device's MDM management ID is a UUID, unlike its numeric Jamf Pro ID. */
export function jamfManagementId(value: unknown): string {
  const id = String(value ?? '').trim()
  if (!isValidUuid(id)) {
    throw new Error('Management ID must be a UUID, not the numeric Jamf Pro ID')
  }
  return id
}

function parseJson(text: string, name: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${name} must be valid JSON`)
  }
}

/** Accepts an array, a JSON array, or a comma-separated string. */
export function jamfList(value: unknown, name: string): string[] {
  let values: unknown = value
  if (typeof values === 'string') {
    const text = values.trim()
    values = text.startsWith('[') ? parseJson(text, name) : text.split(',')
  }
  const entries = (Array.isArray(values) ? values : [values])
    .map((entry) => String(entry ?? '').trim())
    .filter(Boolean)
  if (entries.length === 0) throw new Error(`${name} is required`)
  if (entries.length > MAX_LIST_ENTRIES) {
    throw new Error(`${name} can contain at most ${MAX_LIST_ENTRIES} entries`)
  }
  return [...new Set(entries)]
}

function jamfSections(
  value: unknown,
  allowed: readonly string[],
  defaults: readonly string[]
): readonly string[] {
  if (!jamfText(value)) return defaults
  const sections = jamfList(value, 'Sections').map((section) => section.toUpperCase())
  const unknown = sections.find((section) => !allowed.includes(section))
  if (unknown) {
    throw new Error(`Unknown section "${unknown}". Use one of: ${allowed.join(', ')}`)
  }
  return sections
}

const COMPUTER_SECTIONS = [
  'GENERAL',
  'DISK_ENCRYPTION',
  'PURCHASING',
  'APPLICATIONS',
  'STORAGE',
  'USER_AND_LOCATION',
  'CONFIGURATION_PROFILES',
  'PRINTERS',
  'SERVICES',
  'HARDWARE',
  'LOCAL_USER_ACCOUNTS',
  'CERTIFICATES',
  'ATTACHMENTS',
  'PACKAGE_RECEIPTS',
  'SECURITY',
  'OPERATING_SYSTEM',
  'LICENSED_SOFTWARE',
  'IBEACONS',
  'SOFTWARE_UPDATES',
  'EXTENSION_ATTRIBUTES',
  'CONTENT_CACHING',
  'GROUP_MEMBERSHIPS',
] as const

const DEFAULT_COMPUTER_SECTIONS = [
  'GENERAL',
  'HARDWARE',
  'OPERATING_SYSTEM',
  'USER_AND_LOCATION',
] as const

export const jamfComputerSectionsParam = {
  sections: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated inventory sections to return, in place of the default. Default: GENERAL,HARDWARE,OPERATING_SYSTEM,USER_AND_LOCATION. Anything else, such as APPLICATIONS, SECURITY, DISK_ENCRYPTION, LOCAL_USER_ACCOUNTS, GROUP_MEMBERSHIPS, or EXTENSION_ATTRIBUTES, is returned only when listed. Keep GENERAL in the list for the name and management ID. An extension attribute shown in another section needs that section listed too',
  },
} as const satisfies ToolConfig['params']

export function jamfComputerSections(value: unknown): readonly string[] {
  return jamfSections(value, COMPUTER_SECTIONS, DEFAULT_COMPUTER_SECTIONS)
}

const MOBILE_DEVICE_SECTIONS = [
  'GENERAL',
  'HARDWARE',
  'USER_AND_LOCATION',
  'PURCHASING',
  'SECURITY',
  'APPLICATIONS',
  'EBOOKS',
  'NETWORK',
  'SERVICE_SUBSCRIPTIONS',
  'CERTIFICATES',
  'PROFILES',
  'USER_PROFILES',
  'PROVISIONING_PROFILES',
  'SHARED_USERS',
  'GROUPS',
  'EXTENSION_ATTRIBUTES',
] as const

const DEFAULT_MOBILE_DEVICE_SECTIONS = ['GENERAL', 'HARDWARE', 'USER_AND_LOCATION'] as const

export const jamfMobileDeviceSectionsParam = {
  sections: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Comma-separated inventory sections to return, in place of the default. Default: GENERAL,HARDWARE,USER_AND_LOCATION. Anything else, such as APPLICATIONS, SECURITY, PROFILES, CERTIFICATES, GROUPS, or EXTENSION_ATTRIBUTES, is returned only when listed. Keep GENERAL in the list for the name and management ID. An extension attribute shown in another section needs that section listed too',
  },
} as const satisfies ToolConfig['params']

export function jamfMobileDeviceSections(value: unknown): readonly string[] {
  return jamfSections(value, MOBILE_DEVICE_SECTIONS, DEFAULT_MOBILE_DEVICE_SECTIONS)
}

/**
 * Jamf puts an extension attribute inside whichever section an admin chose for it, so the
 * default sections can carry them too. They are kept only when their own section was asked for.
 */
export function jamfRequestedSections(
  device: Record<string, unknown>,
  sections: readonly string[]
): Record<string, unknown> {
  if (sections.includes('EXTENSION_ATTRIBUTES')) return device
  return Object.fromEntries(
    Object.entries(omit(device, ['extensionAttributes'])).map(([key, section]) => [
      key,
      isRecordLike(section) ? omit(section, ['extensionAttributes']) : section,
    ])
  )
}

export function jamfOneOf(value: unknown, allowed: string[], name: string): string {
  const match = allowed.find((option) => option === value)
  if (!match) throw new Error(`${name} must be one of: ${allowed.join(', ')}`)
  return match
}

export function jamfPage(params: { page?: number; pageSize?: number }) {
  const page = params.page ?? 0
  const pageSize = params.pageSize ?? 100
  if (!Number.isSafeInteger(page) || page < 0) {
    throw new Error('Page must be a whole number, starting at 0')
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new Error(`Page size must be from 1 to ${MAX_PAGE_SIZE}`)
  }
  return { page, 'page-size': pageSize }
}

/** Trimmed text, or undefined when blank, so an empty field is never sent as a change. */
export function jamfText(value: unknown): string | undefined {
  return String(value ?? '').trim() || undefined
}

/** A Jamf Pro API ID, which the API sends as a string; a number is read as one too. */
export function jamfIdText(value: unknown): string | null {
  return typeof value === 'number' ? String(value) : toStringOrNull(value)
}

/**
 * An RSQL filter that ANDs the filled-in comparisons, each value quoted. A value holding a quote
 * or backslash is refused, since Jamf does not document how it escapes them.
 */
export function jamfRsql(
  comparisons: readonly [field: string, operator: '==' | '!=', value: unknown][]
): string | undefined {
  const clauses = comparisons.flatMap(([field, operator, value]) => {
    const text = jamfText(value)
    if (text === undefined) return []
    if (/["\\]/.test(text)) throw new Error(`${field} cannot contain a quote or a backslash`)
    return [`${field}${operator}"${text}"`]
  })
  return clauses.length > 0 ? clauses.join(';') : undefined
}

/** Refuses a disruptive action unless the user turned its confirmation on. */
export function requireJamfConfirmation(
  confirmed: unknown,
  field: 'Confirm Action' | 'Confirm Lock' | 'Confirm Unmanage' | 'Confirm Erase' = 'Confirm Action'
): void {
  if (confirmed !== true) {
    throw new Error(`Turn on ${field} before running this on a device`)
  }
}

/** The PIN that unlocks a locked or erased Mac. */
export function jamfPin(value: unknown): string | undefined {
  const pin = jamfText(value)
  if (pin && !/^\d{6}$/.test(pin)) throw new Error('PIN must be exactly six digits')
  return pin
}

/** An object of the fields that were filled in, or undefined when none were. */
export function jamfGroup(value: Record<string, unknown>): Record<string, unknown> | undefined {
  const fields = filterUndefined(value)
  return Object.keys(fields).length > 0 ? fields : undefined
}

/** Drops blank fields, and refuses an update that would change nothing. */
export function jamfChanges(value: Record<string, unknown>): Record<string, unknown> {
  const changes = jamfGroup(value)
  if (!changes) throw new Error('Enter at least one field to update')
  return changes
}

export function jamfExtensionAttributes(value: unknown): Record<string, unknown>[] | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'string' ? parseJson(value, 'Extension attributes') : value
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isRecordLike)) {
    throw new Error('Extension attributes must be a JSON array of objects')
  }
  return parsed
}

/**
 * The Classic API's partial group update: it adds or removes the listed devices and leaves
 * the rest of the group alone.
 *
 * @see https://developer.jamf.com/jamf-pro/reference/updatecomputergroupbyid
 */
export function jamfGroupMembersXml(
  device: 'computer' | 'mobile_device',
  action: unknown,
  deviceIds: unknown
): string {
  if (action !== 'add' && action !== 'remove') {
    throw new Error('Membership action must be add or remove')
  }
  const ids = jamfList(deviceIds, 'Device IDs').map((id) => jamfId(id, 'Each device ID'))
  const list = `${device}_${action === 'add' ? 'additions' : 'deletions'}`
  const members = ids.map((id) => `<${device}><id>${id}</id></${device}>`).join('')
  return `<${device}_group><${list}>${members}</${list}></${device}_group>`
}

/** A queued MDM command for one device. */
export function jamfMdmCommand(
  managementId: unknown,
  commandType: string,
  options: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    clientData: [{ managementId: jamfManagementId(managementId) }],
    commandData: filterUndefined({ commandType, ...options }),
  }
}

/** Keys whose values unlock a device and must not reach run logs. */
const SECRET_KEYS = new Set(['airplaypassword', 'bootstraptoken', 'unlocktoken'])

function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets)
  if (!isRecordLike(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SECRET_KEYS.has(key.toLowerCase()))
      .map(([key, entry]) => [key, withoutSecrets(entry)])
  )
}

/** Reads one record, without the passwords and unlock tokens some inventory records carry. */
export async function readJamfRecord(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json()
  if (!isRecordLike(body)) throw new Error('Jamf Pro returned an unexpected response')
  return toRecord(withoutSecrets(body))
}

/** Reads one `{ totalCount, results }` page. */
export async function readJamfPage(
  response: Response
): Promise<{ results: Record<string, unknown>[]; totalCount: number | null }> {
  const body = await readJamfRecord(response)
  if (!Array.isArray(body.results)) throw new Error('Jamf Pro returned an unexpected response')
  return { results: body.results.map(toRecord), totalCount: toNumberOrNull(body.totalCount) }
}

/**
 * A list whose every entry is a record. Anything else is refused, so a malformed response never
 * reads as a record of nulls.
 */
export function jamfRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isRecordLike)) {
    throw new Error('Jamf Pro returned an unexpected response')
  }
  return value
}

/** A list of records a record may leave out, such as a patch version no app must quit for. */
export function jamfOptionalRecords(value: unknown): Record<string, unknown>[] {
  return value === undefined || value === null ? [] : jamfRecords(value)
}

/** Reads a response that is a bare array of records, without the secrets some records carry. */
export async function readJamfList(response: Response): Promise<Record<string, unknown>[]> {
  return jamfRecords(withoutSecrets(await response.json()))
}

/**
 * Reads the acknowledgement of a queued action. The action is already queued by then, so an
 * unreadable body must not report it as failed and invite a second run.
 */
export async function readJamfAccepted(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null)
  return toRecord(Array.isArray(body) ? body[0] : body)
}

export async function readJamfDeviceAction(response: Response): Promise<{
  accepted: boolean
  commandUuid: string | null
}> {
  const body = await readJamfAccepted(response)
  return { accepted: true, commandUuid: toStringOrNull(body.commandUuid) }
}

export async function readJamfMdmCommand(response: Response): Promise<{
  accepted: boolean
  commandId: string | null
}> {
  const body = await readJamfAccepted(response)
  return { accepted: true, commandId: toStringOrNull(body.id) }
}

/**
 * A Classic API list. Its published schema nests each entry under its type
 * (`[{ computer: {...} }]`), so both that and a plain entry are read.
 */
export function jamfClassicList(value: unknown, entryKey: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('Jamf Pro returned an unexpected response')
  return value.flatMap((entry) => {
    const record = toRecord(entry)
    const item = isRecordLike(record[entryKey]) ? record[entryKey] : record
    return item.id === undefined ? [] : [item]
  })
}

/**
 * A Classic list a record may leave out, such as a policy with no scripts, each entry read with or
 * without its type's wrapper. Directory users and groups can come with a name and no id, so either
 * identifies an entry. A list that is not an array, or an entry that is not a record or names
 * nothing, is refused rather than skipped, so a malformed response never reads as fewer entries.
 */
export function jamfClassicEntries(value: unknown, entryKey: string): Record<string, unknown>[] {
  if (value === undefined || value === null || value === '') return []
  return jamfRecords(value).map((entry) => {
    const item = entryKey in entry ? entry[entryKey] : entry
    if (
      !isRecordLike(item) ||
      (jamfIdText(item.id) === null && toStringOrNull(item.name) === null)
    ) {
      throw new Error('Jamf Pro returned an unexpected response')
    }
    return item
  })
}

/** A Classic API record, whether or not it is wrapped in its type's name. */
export function jamfClassicRecord(
  body: Record<string, unknown>,
  key: string
): Record<string, unknown> {
  return isRecordLike(body[key]) ? body[key] : body
}

export const JAMF_ACCEPTED_OUTPUT = {
  type: 'boolean',
  description: 'Jamf Pro queued the action; it runs when the device checks in',
} as const satisfies OutputProperty

export const JAMF_COMMAND_UUID_OUTPUT = {
  type: 'string',
  description: 'UUID of the queued command, usable as a uuid filter in List MDM Commands',
  nullable: true,
} as const

export const JAMF_COMMAND_ID_OUTPUT = {
  type: 'string',
  description: 'ID Jamf Pro returned for the queued command',
  nullable: true,
} as const

export const JAMF_TOTAL_OUTPUT = {
  type: 'number',
  description: 'Total matching records across all pages',
  nullable: true,
} as const

export const JAMF_COMPUTER_PROPERTIES = {
  id: { type: 'string', description: 'Jamf Pro computer ID' },
  udid: { type: 'string', description: 'Hardware UDID' },
  general: {
    type: 'object',
    optional: true,
    open: true,
    description: 'General section',
    properties: {
      name: { type: 'string', description: 'Computer name' },
      managementId: { type: 'string', description: 'Management ID used for MDM commands' },
      assetTag: { type: 'string', description: 'Asset tag' },
      lastIpAddress: { type: 'string', description: 'Last IP address' },
      jamfBinaryVersion: { type: 'string', description: 'Jamf binary version' },
      supervised: { type: 'boolean', description: 'Whether the computer is supervised' },
      reportDate: { type: 'string', description: 'Last inventory report' },
      lastContact: { type: 'string', description: 'Last contact' },
      lastEnrolledDate: { type: 'string', description: 'Last enrollment' },
    },
  },
  hardware: {
    type: 'object',
    optional: true,
    open: true,
    description: 'Hardware section',
    properties: {
      serialNumber: { type: 'string', description: 'Serial number' },
      model: { type: 'string', description: 'Model' },
      modelIdentifier: { type: 'string', description: 'Model identifier' },
      macAddress: { type: 'string', description: 'MAC address' },
      appleSilicon: { type: 'boolean', description: 'Whether it has Apple silicon' },
    },
  },
  operatingSystem: {
    type: 'object',
    optional: true,
    open: true,
    description: 'Operating system section',
    properties: {
      name: { type: 'string', description: 'OS name' },
      version: { type: 'string', description: 'OS version' },
      build: { type: 'string', description: 'OS build' },
      fileVault2Status: { type: 'string', description: 'FileVault status' },
    },
  },
  userAndLocation: {
    type: 'object',
    optional: true,
    open: true,
    description: 'User and location section',
    properties: {
      username: { type: 'string', description: 'Assigned username' },
      realname: { type: 'string', description: 'Full name' },
      email: { type: 'string', description: 'Email' },
      departmentId: { type: 'string', description: 'Department ID' },
      buildingId: { type: 'string', description: 'Building ID' },
    },
  },
} as const satisfies Record<string, OutputProperty>

export const JAMF_MOBILE_DEVICE_PROPERTIES = {
  mobileDeviceId: { type: 'string', description: 'Jamf Pro mobile device ID' },
  deviceType: { type: 'string', description: 'Device type, such as iOS' },
  general: {
    type: 'object',
    optional: true,
    description: 'General section, including managementId and displayName',
    open: true,
  },
  hardware: {
    type: 'object',
    optional: true,
    description: 'Hardware section, including serialNumber and model',
    open: true,
  },
  userAndLocation: {
    type: 'object',
    optional: true,
    description: 'Assigned person and location',
    open: true,
  },
} as const satisfies Record<string, OutputProperty>
