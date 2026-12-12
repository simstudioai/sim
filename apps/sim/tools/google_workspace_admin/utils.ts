import { toBooleanOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecord, toRecordOrNull } from '@sim/utils/object'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Base URL of the Admin SDK Directory API. */
export const DIRECTORY_API_BASE = 'https://admin.googleapis.com/admin/directory/v1'

/** Base URL of the Enterprise License Manager API. */
export const LICENSING_API_BASE = 'https://licensing.googleapis.com/apps/licensing/v1'

/** Base URL of the Admin SDK Data Transfer API. */
export const DATA_TRANSFER_API_BASE = 'https://admin.googleapis.com/admin/datatransfer/v1'

/**
 * The one scope each family of tools asks for. A tool names only its own scope, so a
 * domain-wide-delegation service account mints a token for just that call, and an admin
 * authorises only the families their workflows use.
 */
export const GOOGLE_WORKSPACE_ADMIN_SCOPES = {
  user: 'https://www.googleapis.com/auth/admin.directory.user',
  userSecurity: 'https://www.googleapis.com/auth/admin.directory.user.security',
  orgUnit: 'https://www.googleapis.com/auth/admin.directory.orgunit',
  licensing: 'https://www.googleapis.com/auth/apps.licensing',
  dataTransfer: 'https://www.googleapis.com/auth/admin.datatransfer',
} as const

/** The account alias the Directory API accepts in place of the customer ID. */
export const DEFAULT_CUSTOMER = 'my_customer'

/** Authorization and content-type headers for every Admin SDK call. */
export function adminHeaders(params: { accessToken: string }): Record<string, string> {
  return {
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json',
  }
}

/** Sets each query param that has a value, so blank fields fall back to Google's defaults. */
export function setQueryParams(
  url: URL,
  params: Record<string, string | number | boolean | undefined | null>
): void {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    url.searchParams.set(key, String(value))
  }
}

/** The `users/{userKey}` path for a primary email, alias email, or user ID. */
export function userPath(userKey: string): string {
  return `${DIRECTORY_API_BASE}/users/${safeUrlPathSegment(userKey, 'userKey')}`
}

/** The org-unit collection path for a customer, defaulting to the caller's own account. */
export function orgUnitsPath(customerId: string | undefined): string {
  const customer = customerId?.trim() || DEFAULT_CUSTOMER
  return `${DIRECTORY_API_BASE}/customer/${safeUrlPathSegment(customer, 'customerId')}/orgunits`
}

/**
 * Encodes an org unit path for the Directory API's `{+orgUnitPath}` segment: the path
 * without its leading slash, slashes kept, each segment encoded and checked on its own. A
 * unique `id:...` org unit ID has no slashes and passes through as one segment.
 */
export function encodeOrgUnitPath(orgUnitPath: string): string {
  const trimmed = orgUnitPath.trim().replace(/^\/+/, '')
  if (!trimmed) {
    throw new Error('orgUnitPath must name an organizational unit below the root')
  }
  return trimmed
    .split('/')
    .map((segment) => safeUrlPathSegment(segment, 'orgUnitPath'))
    .join('/')
}

/**
 * Parses a JSON-object param that may arrive as an object or as JSON text, so a value typed
 * in the editor and one passed by a model reach the API the same way.
 */
function parseJsonObject(value: unknown, paramName: string): Record<string, unknown> | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(`${paramName} must be valid JSON`)
    }
  }
  if (!isRecordLike(parsed)) {
    throw new Error(`${paramName} must be a JSON object`)
  }
  return parsed
}

/** Profile fields create and update share: manager, department, job title, custom schemas. */
export interface GoogleWorkspaceUserProfileParams {
  managerEmail?: string
  department?: string
  jobTitle?: string
  customSchemas?: Record<string, unknown> | string
}

/** Whether any param needs the user's current `relations` or `organizations` to merge into. */
export function needsExistingProfileLists(params: GoogleWorkspaceUserProfileParams): boolean {
  return Boolean(
    params.managerEmail?.trim() || params.department?.trim() || params.jobTitle?.trim()
  )
}

/**
 * Builds the User fields for the shared profile params. Google replaces a whole list on update,
 * so `existing` (the user as Google returns it) supplies the entries to keep: a manager replaces
 * only the first `manager` relation, and a department or job title changes only the primary
 * organization. Every other entry is sent back unchanged. On create there is nothing to keep.
 */
export function buildUserProfileFields(
  params: GoogleWorkspaceUserProfileParams,
  existing?: unknown
): Record<string, unknown> {
  const fields: Record<string, unknown> = {}
  const current = toRecord(existing)
  const managerEmail = params.managerEmail?.trim()
  if (managerEmail) {
    const relations = [...toArray(current.relations)]
    const manager = { type: 'manager', value: managerEmail }
    const index = relations.findIndex((relation) => toRecord(relation).type === 'manager')
    if (index === -1) relations.push(manager)
    else relations[index] = manager
    fields.relations = relations
  }
  const department = params.department?.trim()
  const jobTitle = params.jobTitle?.trim()
  if (department || jobTitle) {
    const organizations = [...toArray(current.organizations)]
    const changes = {
      ...(department ? { department } : {}),
      ...(jobTitle ? { title: jobTitle } : {}),
    }
    const index = organizations.findIndex((org) => toRecord(org).primary === true)
    if (index === -1) organizations.push({ primary: true, ...changes })
    else organizations[index] = { ...toRecord(organizations[index]), ...changes }
    fields.organizations = organizations
  }
  const customSchemas = parseJsonObject(params.customSchemas, 'customSchemas')
  if (customSchemas) fields.customSchemas = customSchemas
  return fields
}

/** The params Update User reads, as the operation receives them. */
export interface GoogleWorkspaceUpdateUserFields extends GoogleWorkspaceUserProfileParams {
  primaryEmail?: string
  givenName?: string
  familyName?: string
  orgUnitPath?: string
  recoveryEmail?: string
  recoveryPhone?: string
}

/**
 * The PATCH body for Update User. `existing` is the user before the change, needed only when
 * {@link needsExistingProfileLists} says a list must be merged. Throws when nothing would change.
 */
export function buildUpdateUserBody(
  params: GoogleWorkspaceUpdateUserFields,
  existing?: unknown
): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const primaryEmail = params.primaryEmail?.trim()
  const givenName = params.givenName?.trim()
  const familyName = params.familyName?.trim()
  const orgUnitPath = params.orgUnitPath?.trim()
  const recoveryEmail = params.recoveryEmail?.trim()
  const recoveryPhone = params.recoveryPhone?.trim()
  if (primaryEmail) body.primaryEmail = primaryEmail
  if (givenName || familyName) {
    body.name = {
      ...(givenName ? { givenName } : {}),
      ...(familyName ? { familyName } : {}),
    }
  }
  if (orgUnitPath) body.orgUnitPath = orgUnitPath
  if (recoveryEmail) body.recoveryEmail = recoveryEmail
  if (recoveryPhone) body.recoveryPhone = recoveryPhone
  Object.assign(body, buildUserProfileFields(params, existing))
  if (Object.keys(body).length === 0) {
    throw new Error('Set at least one field to update')
  }
  return body
}

/** The User fields the user tools return, as documented on the Directory API User resource. */
export interface GoogleWorkspaceUser {
  id: string | null
  primaryEmail: string | null
  name: { givenName: string | null; familyName: string | null; fullName: string | null }
  isAdmin: boolean | null
  isDelegatedAdmin: boolean | null
  suspended: boolean | null
  suspensionReason: string | null
  archived: boolean | null
  orgUnitPath: string | null
  customerId: string | null
  creationTime: string | null
  lastLoginTime: string | null
  deletionTime: string | null
  isEnrolledIn2Sv: boolean | null
  isEnforcedIn2Sv: boolean | null
  changePasswordAtNextLogin: boolean | null
  recoveryEmail: string | null
  recoveryPhone: string | null
  aliases: string[]
  relations: unknown[]
  organizations: unknown[]
  customSchemas: Record<string, unknown> | null
}

function stringsOnly(value: unknown): string[] {
  return toArray(value).filter((entry): entry is string => typeof entry === 'string')
}

/** Maps a Directory API User resource to the fields the tools document. */
export function mapUser(raw: unknown): GoogleWorkspaceUser {
  const user = toRecord(raw)
  const name = toRecord(user.name)
  return {
    id: toStringOrNull(user.id),
    primaryEmail: toStringOrNull(user.primaryEmail),
    name: {
      givenName: toStringOrNull(name.givenName),
      familyName: toStringOrNull(name.familyName),
      fullName: toStringOrNull(name.fullName),
    },
    isAdmin: toBooleanOrNull(user.isAdmin),
    isDelegatedAdmin: toBooleanOrNull(user.isDelegatedAdmin),
    suspended: toBooleanOrNull(user.suspended),
    suspensionReason: toStringOrNull(user.suspensionReason),
    archived: toBooleanOrNull(user.archived),
    orgUnitPath: toStringOrNull(user.orgUnitPath),
    customerId: toStringOrNull(user.customerId),
    creationTime: toStringOrNull(user.creationTime),
    lastLoginTime: toStringOrNull(user.lastLoginTime),
    deletionTime: toStringOrNull(user.deletionTime),
    isEnrolledIn2Sv: toBooleanOrNull(user.isEnrolledIn2Sv),
    isEnforcedIn2Sv: toBooleanOrNull(user.isEnforcedIn2Sv),
    changePasswordAtNextLogin: toBooleanOrNull(user.changePasswordAtNextLogin),
    recoveryEmail: toStringOrNull(user.recoveryEmail),
    recoveryPhone: toStringOrNull(user.recoveryPhone),
    aliases: stringsOnly(user.aliases),
    relations: toArray(user.relations),
    organizations: toArray(user.organizations),
    customSchemas: toRecordOrNull(user.customSchemas),
  }
}

/** The OrgUnit fields the org unit tools return. */
export interface GoogleWorkspaceOrgUnit {
  orgUnitId: string | null
  name: string | null
  orgUnitPath: string | null
  parentOrgUnitId: string | null
  parentOrgUnitPath: string | null
  description: string | null
}

/** Maps a Directory API OrgUnit resource. */
export function mapOrgUnit(raw: unknown): GoogleWorkspaceOrgUnit {
  const unit = toRecord(raw)
  return {
    orgUnitId: toStringOrNull(unit.orgUnitId),
    name: toStringOrNull(unit.name),
    orgUnitPath: toStringOrNull(unit.orgUnitPath),
    parentOrgUnitId: toStringOrNull(unit.parentOrgUnitId),
    parentOrgUnitPath: toStringOrNull(unit.parentOrgUnitPath),
    description: toStringOrNull(unit.description),
  }
}

/** The LicenseAssignment fields the license tools return. */
export interface GoogleWorkspaceLicenseAssignment {
  userId: string | null
  productId: string | null
  productName: string | null
  skuId: string | null
  skuName: string | null
}

/** Maps an Enterprise License Manager LicenseAssignment resource. */
export function mapLicenseAssignment(raw: unknown): GoogleWorkspaceLicenseAssignment {
  const assignment = toRecord(raw)
  return {
    userId: toStringOrNull(assignment.userId),
    productId: toStringOrNull(assignment.productId),
    productName: toStringOrNull(assignment.productName),
    skuId: toStringOrNull(assignment.skuId),
    skuName: toStringOrNull(assignment.skuName),
  }
}

/** A transfer parameter: a key such as `PRIVACY_LEVEL` and its values. */
interface GoogleWorkspaceTransferParam {
  key: string | null
  value: string[]
}

function mapTransferParams(raw: unknown): GoogleWorkspaceTransferParam[] {
  return toArray(raw).map((entry) => {
    const param = toRecord(entry)
    return {
      key: toStringOrNull(param.key),
      value: stringsOnly(param.value),
    }
  })
}

/** The Application fields the data transfer tools return. */
export interface GoogleWorkspaceTransferApplication {
  id: string | null
  name: string | null
  transferParams: GoogleWorkspaceTransferParam[]
}

/** Maps a Data Transfer API Application resource. Its int64 ID arrives as a string. */
export function mapTransferApplication(raw: unknown): GoogleWorkspaceTransferApplication {
  const app = toRecord(raw)
  return {
    id: toStringOrNull(app.id),
    name: toStringOrNull(app.name),
    transferParams: mapTransferParams(app.transferParams),
  }
}

/** The DataTransfer fields the data transfer tools return. */
export interface GoogleWorkspaceDataTransfer {
  id: string | null
  oldOwnerUserId: string | null
  newOwnerUserId: string | null
  overallTransferStatusCode: string | null
  requestTime: string | null
  applicationDataTransfers: Array<{
    applicationId: string | null
    applicationTransferStatus: string | null
    applicationTransferParams: GoogleWorkspaceTransferParam[]
  }>
}

/** Maps a Data Transfer API DataTransfer resource. */
export function mapDataTransfer(raw: unknown): GoogleWorkspaceDataTransfer {
  const transfer = toRecord(raw)
  return {
    id: toStringOrNull(transfer.id),
    oldOwnerUserId: toStringOrNull(transfer.oldOwnerUserId),
    newOwnerUserId: toStringOrNull(transfer.newOwnerUserId),
    overallTransferStatusCode: toStringOrNull(transfer.overallTransferStatusCode),
    requestTime: toStringOrNull(transfer.requestTime),
    applicationDataTransfers: toArray(transfer.applicationDataTransfers).map((entry) => {
      const app = toRecord(entry)
      return {
        applicationId: toStringOrNull(app.applicationId),
        applicationTransferStatus: toStringOrNull(app.applicationTransferStatus),
        applicationTransferParams: mapTransferParams(app.applicationTransferParams),
      }
    }),
  }
}

/** Reads a JSON body. The executor has already turned a failed status into an error. */
export async function readJson(response: Response): Promise<Record<string, unknown>> {
  return toRecord(await response.json())
}

/** The `product/{productId}/sku/{skuId}` path shared by every license call. */
export function licenseSkuPath(productId: string, skuId: string): string {
  return `${LICENSING_API_BASE}/product/${safeUrlPathSegment(productId, 'productId')}/sku/${safeUrlPathSegment(skuId, 'skuId')}`
}

/**
 * Parses the transfer parameters of one application, given as a JSON array of
 * `{ "key": "PRIVACY_LEVEL", "value": ["PRIVATE", "SHARED"] }` entries.
 */
export function parseTransferParams(
  value: unknown
): Array<{ key: string; value: string[] }> | undefined {
  if (value === undefined || value === null || value === '') return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error('applicationTransferParams must be valid JSON')
    }
  }
  if (!Array.isArray(parsed)) {
    throw new Error('applicationTransferParams must be a JSON array')
  }
  return parsed.map((entry) => {
    const param = toRecord(entry)
    const values = Array.isArray(param.value) ? param.value : [param.value]
    if (typeof param.key !== 'string' || !param.key || values.some((v) => typeof v !== 'string')) {
      throw new Error(
        'Each transfer parameter needs a string key and a list of string values, such as {"key": "PRIVACY_LEVEL", "value": ["PRIVATE", "SHARED"]}'
      )
    }
    return { key: param.key, value: values as string[] }
  })
}
