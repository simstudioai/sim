/**
 * Request and response helpers shared by the Autodesk Forma (Autodesk Construction Cloud) tools:
 * Issues, RFIs, Submittals, Sheets, and Account Admin. Client-safe.
 *
 * Project IDs are accepted with or without the Data Management `b.` prefix and stripped, which
 * every API here accepts (Sheets takes either form; the others require the bare ID).
 *
 * @see https://aps.autodesk.com/en/docs/acc/v1/overview/
 */

import { isRecordLike, toRecord } from '@sim/utils/object'
import {
  type AutodeskRegion,
  autodeskApiUrl,
  autodeskHeaders,
  resolveAutodeskRegion,
  toFormaProjectId,
} from '@/tools/autodesk/shared'

type QueryValue = string | number | boolean | null | undefined | readonly string[]

/**
 * The region header value for an ACC call, or `undefined` to send none. ACC routes a request
 * without a region header automatically, so a user connection with no region set must not be
 * pinned to US: only an explicit override or an app credential's saved region is sent.
 */
function formaRegion(
  region?: string | null,
  credentialRegion?: string | null
): AutodeskRegion | undefined {
  if (!region?.trim() && !credentialRegion?.trim()) return undefined
  return resolveAutodeskRegion(region, credentialRegion)
}

/** Headers for the Issues API, which reads its optional region from `x-ads-region`. */
export function issuesHeaders(
  params: { accessToken: string; region?: string },
  contentType?: string
): Record<string, string> {
  return autodeskHeaders({
    accessToken: params.accessToken,
    region: formaRegion(params.region),
    regionHeader: 'x-ads-region',
    contentType,
  })
}

/** Headers for the RFIs and Submittals APIs, which document no region header. */
export function userApiHeaders(
  params: { accessToken: string },
  contentType?: string
): Record<string, string> {
  return autodeskHeaders({ accessToken: params.accessToken, regionHeader: false, contentType })
}

/**
 * Headers for the Sheets API: no region header is documented. An app-only call must name the
 * user it acts for in `x-user-id`.
 */
export function sheetsHeaders(
  params: { accessToken: string; userId?: string },
  contentType?: string
): Record<string, string> {
  return autodeskHeaders({
    accessToken: params.accessToken,
    regionHeader: false,
    contentType,
    userId: params.userId,
  })
}

/** Headers for the Account Admin API, which reads its optional region from `Region`. */
export function adminHeaders(params: {
  accessToken: string
  region?: string
  credentialRegion?: string
}): Record<string, string> {
  return autodeskHeaders({
    accessToken: params.accessToken,
    region: formaRegion(params.region, params.credentialRegion),
    regionHeader: 'region',
  })
}

/** A full ACC URL with the bare project ID substituted into `/…/projects/{projectId}`. */
export function formaProjectUrl(apiBase: string, projectId: string, path = ''): string {
  return autodeskApiUrl(
    `${apiBase}/projects/${encodeURIComponent(toFormaProjectId(projectId))}${path}`
  )
}

/** The ACC account ID: a Data Management hub ID (`b.<accountId>`) with its prefix stripped. */
export function toFormaAccountId(hubId: string): string {
  try {
    return toFormaProjectId(hubId)
  } catch (error) {
    throw new Error(
      error instanceof Error ? error.message.replace('Project ID', 'Hub ID') : 'Hub ID is required'
    )
  }
}

/** Encodes one path segment after rejecting blanks and path metacharacters. */
export function formaPathId(value: string | undefined, label: string): string {
  const id = value?.trim()
  if (!id) throw new Error(`${label} is required`)
  if (/[/?#\\]/.test(id)) throw new Error(`${label} must not contain "/", "?", "#", or "\\"`)
  if (id === '.' || id === '..') throw new Error(`${label} is not a valid ID`)
  return encodeURIComponent(id)
}

/**
 * Appends query parameters, skipping blank values. An array repeats the key once per value,
 * which is how the Sheets API reads its repeatable filters.
 */
export function withQuery(url: string, query: Record<string, QueryValue>): string {
  const target = new URL(url)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) {
      for (const entry of value) if (entry !== '') target.searchParams.append(key, entry)
      continue
    }
    const text = String(value).trim()
    if (text !== '') target.searchParams.set(key, text)
  }
  return target.toString()
}

/** A comma-separated list (or an array) as trimmed, non-empty strings. */
export function splitList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry).trim()).filter((entry) => entry !== '')
  }
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

/** A comma-separated list joined back for ACC filters that take `a,b,c`, or undefined when empty. */
export function joinList(value: unknown): string | undefined {
  const entries = splitList(value)
  return entries.length > 0 ? entries.join(',') : undefined
}

/** A number from a block or model value, or undefined when blank. Throws on a non-number. */
export function optionalNumber(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' && String(value).trim() === '') return undefined
  const number = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(number)) throw new Error(`${label} must be a number`)
  return number
}

/** A boolean from a block or model value, or undefined when blank. */
export function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'boolean') return value
  const text = String(value).trim().toLowerCase()
  if (text === 'true') return true
  if (text === 'false') return false
  return undefined
}

/** A trimmed string, or undefined when blank. */
export function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text
}

/** A JSON value given as a JSON string or already parsed, or undefined when blank. */
export function parseJsonValue(value: unknown, label: string): unknown {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${label} must be valid JSON`)
  }
}

/**
 * Issue custom attribute filters as `filter[customAttributes][<definitionId>]=a,b` query entries,
 * from a JSON object mapping each attribute definition ID to a value or a list of values.
 */
export function customAttributeFilters(value: unknown): Record<string, string> {
  const parsed = parseJsonValue(value, 'Custom attribute filters')
  if (parsed === undefined) return {}
  if (!isRecordLike(parsed) || Array.isArray(parsed)) {
    throw new Error(
      'Custom attribute filters must be a JSON object of { "<attribute definition ID>": values }'
    )
  }
  const query: Record<string, string> = {}
  for (const [definitionId, values] of Object.entries(parsed)) {
    const id = definitionId.trim()
    if (!/^[\w-]+$/.test(id)) {
      throw new Error('Custom attribute filter keys must be attribute definition IDs')
    }
    if (
      values === null ||
      (typeof values === 'object' && !Array.isArray(values)) ||
      (Array.isArray(values) && values.some((entry) => entry === null || typeof entry === 'object'))
    ) {
      throw new Error('Custom attribute filter values must be a string, number, or array of them')
    }
    const list =
      typeof values === 'number' || typeof values === 'boolean' ? String(values) : joinList(values)
    if (list) query[`filter[customAttributes][${id}]`] = list
  }
  return query
}

/** Copies the listed keys from a provider record, mapping missing values to `null`. */
function pickFields(
  value: unknown,
  keys: readonly string[],
  arrayKeys: readonly string[] = []
): Record<string, unknown> {
  const record = toRecord(value)
  const result: Record<string, unknown> = {}
  for (const key of keys) result[key] = record[key] ?? null
  for (const key of arrayKeys) result[key] = Array.isArray(record[key]) ? record[key] : []
  return result
}

/** The `results` array of an ACC page, or an empty list. */
export function pageResults(data: unknown): unknown[] {
  return isRecordLike(data) && Array.isArray(data.results) ? data.results : []
}

export interface FormaPagination {
  limit: number | null
  offset: number | null
  totalResults: number | null
  nextUrl: string | null
  previousUrl: string | null
}

/** The page's `pagination` block. `nextUrl`/`previousUrl` exist only on Submittals, Sheets, and Admin. */
export function mapPagination(data: unknown): FormaPagination {
  const pagination = toRecord(toRecord(data).pagination)
  const number = (value: unknown) => (typeof value === 'number' ? value : null)
  const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null)
  return {
    limit: number(pagination.limit),
    offset: number(pagination.offset),
    totalResults: number(pagination.totalResults),
    nextUrl: text(pagination.nextUrl),
    previousUrl: text(pagination.previousUrl),
  }
}

/** The offset of the next page, or null on the last page. */
export function nextOffset(pagination: FormaPagination, count: number): number | null {
  if (pagination.totalResults === null || count === 0) return null
  const next = (pagination.offset ?? 0) + count
  return next < pagination.totalResults ? next : null
}

/** Fields of an Issues API `Issue` (fields the API marks "Not relevant" are left out). */
const ISSUE_FIELDS = [
  'id',
  'displayId',
  'title',
  'description',
  'status',
  'issueTypeId',
  'issueSubtypeId',
  'assignedTo',
  'assignedToType',
  'dueDate',
  'startDate',
  'locationId',
  'locationDetails',
  'rootCauseId',
  'published',
  'deleted',
  'deletedAt',
  'deletedBy',
  'permittedActions',
  'commentCount',
  'gpsCoordinates',
  'closedBy',
  'closedAt',
  'createdBy',
  'createdAt',
  'updatedBy',
  'updatedAt',
] as const

const ISSUE_ARRAY_FIELDS = [
  'linkedDocuments',
  'placements',
  'permittedStatuses',
  'permittedAttributes',
  'watchers',
  'customAttributes',
] as const

const COMMENT_FIELDS = ['id', 'body', 'createdAt', 'createdBy'] as const

const SUBTYPE_FIELDS = [
  'id',
  'issueTypeId',
  'title',
  'code',
  'isActive',
  'isReadOnly',
  'orderIndex',
  'createdBy',
  'createdAt',
  'updatedBy',
  'updatedAt',
  'deletedBy',
  'deletedAt',
] as const

const ISSUE_TYPE_FIELDS = [
  'id',
  'title',
  'isActive',
  'createdBy',
  'createdAt',
  'updatedBy',
  'updatedAt',
  'deletedBy',
  'deletedAt',
] as const

const ATTRIBUTE_DEFINITION_FIELDS = [
  'id',
  'title',
  'description',
  'dataType',
  'metadata',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
  'deletedAt',
  'deletedBy',
] as const

const ROOT_CAUSE_CATEGORY_FIELDS = [
  'id',
  'title',
  'isActive',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
  'deletedAt',
  'deletedBy',
] as const

const ROOT_CAUSE_FIELDS = [
  'id',
  'rootCauseCategoryId',
  'title',
  'isActive',
  'deletedAt',
  'deletedBy',
] as const

const ATTRIBUTE_MAPPING_FIELDS = [
  'id',
  'attributeDefinitionId',
  'mappedItemType',
  'mappedItemId',
  'order',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
  'deletedAt',
  'deletedBy',
] as const

/** Fields of an RFI type as listed by the RFIs v3 rfi-types reference page. */
const RFI_TYPE_FIELDS = [
  'id',
  'name',
  'wfType',
  'status',
  'isDefault',
  'dueDateOffset',
  'locationDescription',
  'costImpact',
  'scheduleImpact',
  'priority',
  'reference',
] as const

const RFI_TYPE_ARRAY_FIELDS = [
  'projectReviewer',
  'projectCoordinator',
  'manager',
  'watchers',
  'discipline',
  'category',
] as const

/** Fields of an RFI response or draft response, as listed by the RFI GET reference page. */
const RFI_RESPONSE_FIELDS = [
  'id',
  'state',
  'rfiId',
  'text',
  'status',
  'createdBy',
  'onBehalf',
  'isEditable',
  'createdAt',
  'updatedBy',
  'updatedAt',
  'deletedAt',
] as const

const SUBMITTAL_PACKAGE_FIELDS = [
  'id',
  'specId',
  'title',
  'identifier',
  'description',
  'specIdentifier',
] as const

const SUBMITTAL_SPEC_FIELDS = [
  'id',
  'title',
  'identifier',
  'createdBy',
  'createdAt',
  'updatedBy',
  'updatedAt',
] as const

/** Fields of an RFI (v3) as listed by the search and get reference pages. */
const RFI_FIELDS = [
  'id',
  'customIdentifier',
  'title',
  'question',
  'status',
  'previousStatus',
  'workflowType',
  'rfiTypeId',
  'managerId',
  'constructionManagerId',
  'dueDate',
  'locationDescription',
  'commentsCount',
  'officialResponse',
  'officialResponseStatus',
  'suggestedAnswer',
  'costImpact',
  'scheduleImpact',
  'priority',
  'reference',
  'virtualFolderUrn',
  'respondedAt',
  'respondedBy',
  'answeredAt',
  'answeredBy',
  'closedAt',
  'closedBy',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
] as const

const RFI_ARRAY_FIELDS = [
  'assignedTo',
  'architects',
  'reviewers',
  'coReviewers',
  'watchers',
  'officialResponseActors',
  'locations',
  'discipline',
  'category',
  'customAttributes',
] as const

/** Fields of a Submittals (v2) item as listed by the items reference page. */
const SUBMITTAL_ITEM_FIELDS = [
  'id',
  'identifier',
  'customIdentifier',
  'customIdentifierHumanReadable',
  'title',
  'description',
  'typeId',
  'specId',
  'specIdentifier',
  'specTitle',
  'subsection',
  'priority',
  'revision',
  'stateId',
  'statusId',
  'ballInCourtType',
  'manager',
  'managerType',
  'subcontractor',
  'subcontractorType',
  'dueDate',
  'requiredOnJobDate',
  'requiredDate',
  'requiredApprovalDate',
  'submitterDueDate',
  'managerDueDate',
  'leadTime',
  'sentToSubmitter',
  'receivedFromSubmitter',
  'sentToReview',
  'receivedFromReview',
  'publishedDate',
  'respondedAt',
  'submittedBy',
  'sentToReviewBy',
  'publishedBy',
  'respondedBy',
  'responseId',
  'responseComment',
  'packageId',
  'packageIdentifier',
  'packageTitle',
  'packageSpecIdentifier',
  'folderUrn',
  'createdAt',
  'createdBy',
  'updatedAt',
  'updatedBy',
] as const

const SUBMITTAL_ITEM_ARRAY_FIELDS = [
  'ballInCourtUsers',
  'ballInCourtCompanies',
  'ballInCourtRoles',
  'watchers',
] as const

const SHEET_FIELDS = [
  'id',
  'number',
  'title',
  'versionSet',
  'isCurrent',
  'uploadFileName',
  'uploadId',
  'viewable',
  'collection',
  'deleted',
  'deletedAt',
  'deletedBy',
  'deletedByName',
  'createdAt',
  'createdBy',
  'createdByName',
  'updatedAt',
  'updatedBy',
  'updatedByName',
] as const

const VERSION_SET_FIELDS = [
  'id',
  'name',
  'issuanceDate',
  'collection',
  'createdAt',
  'createdBy',
  'createdByName',
  'updatedAt',
  'updatedBy',
  'updatedByName',
] as const

const ACCOUNT_PROJECT_FIELDS = [
  'id',
  'name',
  'accountId',
  'status',
  'type',
  'classification',
  'platform',
  'jobNumber',
  'startDate',
  'endDate',
  'projectValue',
  'addressLine1',
  'addressLine2',
  'city',
  'stateOrProvince',
  'postalCode',
  'country',
  'latitude',
  'longitude',
  'timezone',
  'constructionType',
  'deliveryMethod',
  'contractType',
  'currentPhase',
  'businessUnitId',
  'lastSignIn',
  'imageUrl',
  'thumbnailImageUrl',
  'memberGroupId',
  'adminGroupId',
  'templateId',
  'sheetCount',
  'companyCount',
  'memberCount',
  'createdAt',
  'updatedAt',
] as const

const PROJECT_USER_FIELDS = [
  'id',
  'autodeskId',
  'email',
  'name',
  'firstName',
  'lastName',
  'jobTitle',
  'phone',
  'companyId',
  'companyName',
  'accessLevels',
  'status',
  'addedOn',
  'updatedAt',
  'imageUrl',
  'industry',
  'aboutMe',
  'addressLine1',
  'addressLine2',
  'city',
  'stateOrProvince',
  'postalCode',
  'country',
] as const

const COMPANY_FIELDS = [
  'id',
  'accountId',
  'name',
  'originalName',
  'trade',
  'description',
  'websiteUrl',
  'erpId',
  'taxId',
  'imageUrl',
  'status',
  'projectSize',
  'userSize',
  'createdAt',
  'updatedAt',
] as const

export function mapIssue(value: unknown): Record<string, unknown> {
  return pickFields(value, ISSUE_FIELDS, ISSUE_ARRAY_FIELDS)
}

export function mapComment(value: unknown): Record<string, unknown> {
  return pickFields(value, COMMENT_FIELDS)
}

export function mapIssueType(value: unknown): Record<string, unknown> {
  const subtypes = isRecordLike(value) && Array.isArray(value.subtypes) ? value.subtypes : []
  return {
    ...pickFields(value, ISSUE_TYPE_FIELDS),
    subtypes: subtypes.map((subtype) => pickFields(subtype, SUBTYPE_FIELDS)),
  }
}

export function mapAttributeDefinition(value: unknown): Record<string, unknown> {
  return pickFields(value, ATTRIBUTE_DEFINITION_FIELDS)
}

export function mapRootCauseCategory(value: unknown): Record<string, unknown> {
  const rootCauses = isRecordLike(value) && Array.isArray(value.rootCauses) ? value.rootCauses : []
  return {
    ...pickFields(value, ROOT_CAUSE_CATEGORY_FIELDS),
    rootCauses: rootCauses.map((rootCause) => pickFields(rootCause, ROOT_CAUSE_FIELDS)),
  }
}

export function mapAttributeMapping(value: unknown): Record<string, unknown> {
  return pickFields(value, ATTRIBUTE_MAPPING_FIELDS)
}

export function mapRfiType(value: unknown): Record<string, unknown> {
  return pickFields(value, RFI_TYPE_FIELDS, RFI_TYPE_ARRAY_FIELDS)
}

/** An RFI's `responses` or `draftResponses` list, each entry reduced to its documented fields. */
export function mapRfiResponses(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map((entry) => pickFields(entry, RFI_RESPONSE_FIELDS)) : []
}

export function mapSubmittalPackage(value: unknown): Record<string, unknown> {
  return pickFields(value, SUBMITTAL_PACKAGE_FIELDS)
}

export function mapSubmittalSpec(value: unknown): Record<string, unknown> {
  return pickFields(value, SUBMITTAL_SPEC_FIELDS)
}

/**
 * The Issues `users/me` profile. `newIssue` is the `issues.new` object, present only when the user
 * can create issues; its `permittedStatuses` are the statuses a new issue may take.
 */
export function mapIssueUserProfile(value: unknown): Record<string, unknown> {
  const record = toRecord(value)
  const issues = toRecord(record.issues)
  return {
    id: typeof record.id === 'string' ? record.id : null,
    isProjectAdmin: typeof record.isProjectAdmin === 'boolean' ? record.isProjectAdmin : null,
    permissionLevels: Array.isArray(record.permissionLevels) ? record.permissionLevels : [],
    newIssue: isRecordLike(issues.new)
      ? pickFields(issues.new, [], ['permittedActions', 'permittedAttributes', 'permittedStatuses'])
      : null,
  }
}

/** One RFI workflow's permitted create statuses: `{ status, maxAssignees, requiredAttributes, permittedAttributes }`. */
function mapRfiPermittedStatuses(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map((entry) =>
        pickFields(entry, ['status', 'maxAssignees'], ['requiredAttributes', 'permittedAttributes'])
      )
    : []
}

/**
 * The RFIs `users/me` profile. `createRfi` holds the statuses the user may create an RFI in, per
 * workflow type (US, EU), and is null when the user cannot create RFIs.
 */
export function mapRfiUserProfile(value: unknown): Record<string, unknown> {
  const record = toRecord(value)
  const createRfi = toRecord(record.permittedActions).createRfi
  const permittedStatuses = toRecord(toRecord(createRfi).permittedStatuses)
  return {
    user: isRecordLike(record.user) ? pickFields(record.user, ['id', 'name', 'role']) : null,
    workflow: isRecordLike(record.workflow)
      ? pickFields(record.workflow, ['type'], ['roles'])
      : null,
    defaultRfiType: typeof record.defaultRfiType === 'string' ? record.defaultRfiType : null,
    createRfi: isRecordLike(createRfi)
      ? {
          wfUS: mapRfiPermittedStatuses(permittedStatuses.wfUS),
          wfEU: mapRfiPermittedStatuses(permittedStatuses.wfEU),
        }
      : null,
  }
}

export function mapRfi(value: unknown): Record<string, unknown> {
  return pickFields(value, RFI_FIELDS, RFI_ARRAY_FIELDS)
}

export function mapSubmittalItem(value: unknown): Record<string, unknown> {
  return pickFields(value, SUBMITTAL_ITEM_FIELDS, SUBMITTAL_ITEM_ARRAY_FIELDS)
}

export function mapSheet(value: unknown): Record<string, unknown> {
  return pickFields(value, SHEET_FIELDS, ['tags', 'paperSize'])
}

export function mapVersionSet(value: unknown): Record<string, unknown> {
  return pickFields(value, VERSION_SET_FIELDS)
}

export function mapAccountProject(value: unknown): Record<string, unknown> {
  return pickFields(value, ACCOUNT_PROJECT_FIELDS, ['products'])
}

export function mapProjectUser(value: unknown): Record<string, unknown> {
  return pickFields(value, PROJECT_USER_FIELDS, ['roleIds', 'roles', 'products'])
}

export function mapCompany(value: unknown): Record<string, unknown> {
  return pickFields(value, COMPANY_FIELDS, ['addresses'])
}

const ISSUE_ASSIGNEE_TYPES = ['user', 'company', 'role'] as const

/** Issue custom attribute values: `[{ attributeDefinitionId, value }]`, as JSON or an array. */
function parseIssueCustomAttributes(value: unknown): Record<string, unknown>[] | undefined {
  const parsed = parseJsonValue(value, 'Custom attributes')
  if (parsed === undefined) return undefined
  if (!Array.isArray(parsed)) {
    throw new Error('Custom attributes must be a JSON array of { attributeDefinitionId, value }')
  }
  return parsed.map((entry) => {
    if (!isRecordLike(entry) || typeof entry.attributeDefinitionId !== 'string') {
      throw new Error('Each custom attribute needs an attributeDefinitionId and a value')
    }
    const attributeValue = entry.value ?? null
    if (
      attributeValue !== null &&
      typeof attributeValue !== 'string' &&
      typeof attributeValue !== 'number'
    ) {
      throw new Error('A custom attribute value must be a string, a number, or null')
    }
    return { attributeDefinitionId: entry.attributeDefinitionId, value: attributeValue }
  })
}

interface IssueBodyInput {
  title?: string
  issueSubtypeId?: string
  status?: string
  description?: string
  assignedTo?: string
  assignedToType?: string
  dueDate?: string
  startDate?: string
  locationId?: string
  locationDetails?: string
  rootCauseId?: string
  published?: boolean | string
  watchers?: unknown
  customAttributes?: unknown
  unassign?: boolean | string
}

/** The `IssuePayload` body for create and update: only the fields that were given. */
export function buildIssueBody(params: IssueBodyInput): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const text = (key: keyof IssueBodyInput, target: string = key) => {
    const value = optionalString(params[key])
    if (value !== undefined) body[target] = value
  }
  text('title')
  text('issueSubtypeId')
  text('status')
  text('description')
  text('dueDate')
  text('startDate')
  text('locationId')
  text('locationDetails')
  text('rootCauseId')

  const assignedTo = optionalString(params.assignedTo)
  if (optionalBoolean(params.unassign)) {
    if (assignedTo) throw new Error('Unassign cannot be combined with Assigned To')
    body.assignedTo = null
    body.assignedToType = null
  } else if (assignedTo) {
    const assignedToType = optionalString(params.assignedToType) ?? 'user'
    if (!(ISSUE_ASSIGNEE_TYPES as readonly string[]).includes(assignedToType)) {
      throw new Error('Assignee Type must be user, company, or role')
    }
    body.assignedTo = assignedTo
    body.assignedToType = assignedToType
  } else if (optionalString(params.assignedToType)) {
    throw new Error('Assignee Type needs Assigned To')
  }

  const published = optionalBoolean(params.published)
  if (published !== undefined) body.published = published
  const watchers = splitList(params.watchers)
  if (watchers.length > 0) body.watchers = watchers
  const customAttributes = parseIssueCustomAttributes(params.customAttributes)
  if (customAttributes) body.customAttributes = customAttributes
  return body
}

interface RfiBodyInput {
  title?: string
  status?: string
  question?: string
  suggestedAnswer?: string
  assignedTo?: unknown
  dueDate?: string
  priority?: string
  costImpact?: string
  scheduleImpact?: string
  locationDescription?: string
  locations?: unknown
  reference?: string
  discipline?: unknown
  category?: unknown
  officialResponse?: string
  officialResponseStatus?: string
  coReviewers?: unknown
  watchers?: unknown
}

const RFI_MEMBER_TYPES = ['user', 'role', 'company']

/**
 * RFI `coReviewers` / `watchers` entries (`{ id, type }`, type user, role, or company), from
 * comma-separated user IDs or a JSON array. Blank leaves the field out; an explicit `[]` clears it.
 */
function rfiMembers(value: unknown, label: string): { id: string; type: string }[] | undefined {
  if (value === undefined || value === null) return undefined
  let entries: unknown = value
  if (typeof value === 'string') {
    const text = value.trim()
    if (text === '') return undefined
    entries = text.startsWith('[') ? parseJsonValue(text, label) : splitList(text)
  }
  if (!Array.isArray(entries)) {
    throw new Error(`${label} must be comma-separated user IDs or a JSON array of { id, type }`)
  }
  return entries.map((entry) => {
    if (typeof entry === 'string' && entry.trim() !== '') return { id: entry.trim(), type: 'user' }
    if (isRecordLike(entry) && typeof entry.id === 'string' && entry.id.trim() !== '') {
      const type = entry.type ?? 'user'
      if (typeof type !== 'string' || !RFI_MEMBER_TYPES.includes(type)) {
        throw new Error(`${label} type must be user, role, or company`)
      }
      return { id: entry.id.trim(), type }
    }
    throw new Error(`Each ${label} entry needs an id`)
  })
}

/** The RFIs v3 create/update body: only the fields that were given. */
export function buildRfiBody(params: RfiBodyInput): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const key of [
    'title',
    'status',
    'question',
    'suggestedAnswer',
    'dueDate',
    'priority',
    'costImpact',
    'scheduleImpact',
    'locationDescription',
    'reference',
    'officialResponse',
    'officialResponseStatus',
  ] as const) {
    const value = optionalString(params[key])
    if (value !== undefined) body[key] = value
  }
  if (typeof body.reference === 'string' && body.reference.length > 20) {
    throw new Error('Reference must be 20 characters or fewer')
  }
  const assignees = splitList(params.assignedTo)
  if (assignees.length > 0) body.assignedTo = assignees.map((id) => ({ id, type: 'user' }))
  for (const key of ['locations', 'discipline', 'category'] as const) {
    const values = splitList(params[key])
    if (values.length > 0) body[key] = values
  }
  const coReviewers = rfiMembers(params.coReviewers, 'Co-reviewers')
  if (coReviewers) body.coReviewers = coReviewers
  const watchers = rfiMembers(params.watchers, 'Watchers')
  if (watchers) body.watchers = watchers
  return body
}

export interface FormaSheetExportStatus {
  exportId: string | null
  status: string | null
  signedUrl: string | null
  exportError: Record<string, unknown> | null
}

/** The fields of a Sheets export job: `{ id, status, result?: { output?: { signedUrl }, error? } }`. */
export function mapSheetExport(data: unknown): FormaSheetExportStatus {
  const record = toRecord(data)
  const result = toRecord(record.result)
  const output = toRecord(result.output)
  return {
    exportId: typeof record.id === 'string' ? record.id : null,
    status: typeof record.status === 'string' ? record.status : null,
    signedUrl: typeof output.signedUrl === 'string' ? output.signedUrl : null,
    exportError: isRecordLike(result.error)
      ? pickFields(result.error, ['code', 'title', 'detail'])
      : null,
  }
}

/** The Sheets export request body: sheet IDs and the markup options that were set. */
export function buildSheetExportBody(params: {
  sheetIds?: unknown
  outputFileName?: string
  includeStandardMarkups?: boolean | string
  includeIssueMarkups?: boolean | string
  includePhotoMarkups?: boolean | string
}): Record<string, unknown> {
  const sheets = splitList(params.sheetIds)
  if (sheets.length === 0) throw new Error('At least one sheet ID is required')
  if (sheets.length > 1000) throw new Error('A sheet export takes at most 1,000 sheets')
  const options: Record<string, unknown> = {}
  const outputFileName = optionalString(params.outputFileName)?.replace(/\.pdf$/i, '')
  if (outputFileName) {
    if (outputFileName.length > 255)
      throw new Error('Output file name must be 255 characters or fewer')
    options.outputFileName = outputFileName
  }
  const markups = [
    ['standardMarkups', params.includeStandardMarkups],
    ['issueMarkups', params.includeIssueMarkups],
    ['photoMarkups', params.includePhotoMarkups],
  ] as const
  for (const [key, value] of markups) {
    const include = optionalBoolean(value)
    if (include !== undefined) {
      options[key] = { includePublishedMarkups: include, includeUnpublishedMarkups: include }
    }
  }
  return Object.keys(options).length > 0 ? { sheets, options } : { sheets }
}
