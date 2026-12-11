/**
 * Request builders, JSON:API projections, and output schemas shared by the Autodesk Docs tools,
 * their in-process upload/download operations, and the Autodesk hub/project/folder selectors.
 *
 * Data Management (`/project/v1`, `/data/v1`) routes every call by the hub in its path, so these
 * requests carry no region header. Client-safe: no server-only imports.
 *
 * @see https://github.com/autodesk-platform-services/aps-sdk-openapi/blob/main/datamanagement/datamanagement.yaml
 */

import { toArray, toRecord } from '@sim/utils/object'
import {
  AUTODESK_ACCESS_TOKEN_PARAM,
  AUTODESK_CREDENTIAL_REGION_PARAM,
  autodeskApiUrl,
  autodeskHeaders,
  ensureDataManagementProjectId,
} from '@/tools/autodesk/shared'
import type {
  AutodeskDocsFolder,
  AutodeskDocsFolderKind,
  AutodeskDocsHub,
  AutodeskDocsItem,
  AutodeskDocsPageOutput,
  AutodeskDocsProject,
  AutodeskDocsVersion,
} from '@/tools/autodesk_docs/types'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The JSON:API media type Data Management requires on POST and PATCH bodies. */
const DATA_MANAGEMENT_CONTENT_TYPE = 'application/vnd.api+json'

export const JSON_API_VERSION = { version: '1.0' } as const

/** Data Management caps `page[limit]` at 200 (its default). */
const MAX_PAGE_LIMIT = 200

/** Folder search accepts `page[number]` 0 through 49 only. */
export const MAX_SEARCH_PAGE_NUMBER = 49

type ToolParam = ToolConfig['params'][string]

/** The `x-user-id` param: lets an app-only credential act as one ACC / BIM 360 user. */
const AUTODESK_DOCS_USER_ID_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-only',
  description:
    'Autodesk user ID to act as (x-user-id). Only for app-only credentials; limits the call to what that user can access.',
} as const satisfies ToolParam

/** Params every Autodesk Docs tool declares. */
export const AUTODESK_DOCS_BASE_PARAMS = {
  accessToken: AUTODESK_ACCESS_TOKEN_PARAM,
  credentialRegion: AUTODESK_CREDENTIAL_REGION_PARAM,
  userId: AUTODESK_DOCS_USER_ID_PARAM,
} as const

export const HUB_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description:
    'Hub ID (e.g., "b.1a2b3c4d-..." for an ACC or BIM 360 account, "a.cGVy..." for Fusion). An ACC account ID without "b." gets it added.',
} as const satisfies ToolParam

export const PROJECT_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Project ID (e.g., "b.5c6d7e8f-..."). An ACC project ID without "b." gets it added.',
} as const satisfies ToolParam

export const ITEM_ID_PARAM = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Item (file) ID (e.g., "urn:adsk.wipprod:dm.lineage:abc123")',
} as const satisfies ToolParam

export const VERSION_ID_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: 'Version ID (e.g., "urn:adsk.wipprod:fs.file:vf.abc123?version=2")',
} as const satisfies ToolParam

export const PAGE_NUMBER_PARAM = {
  type: 'number',
  required: false,
  visibility: 'user-or-llm',
  description: 'Page to return, starting at 0',
} as const satisfies ToolParam

export const PAGE_LIMIT_PARAM = {
  type: 'number',
  required: false,
  visibility: 'user-or-llm',
  description: 'Results per page, 1 to 200 (default 200)',
} as const satisfies ToolParam

/**
 * The `filters` param, with an example that suits the endpoint: folder contents hold folders and
 * items (no `fileType`), while search returns versions.
 */
export function filtersParam(example: string): ToolParam {
  return {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description: `Extra Data Management filters as an object of field to value, e.g. ${example}. Append -lt, -le, -eq, -ge, -gt, -starts, -ends, or -contains to a field to compare; an array matches any of its values.`,
  }
}

/**
 * Characters Autodesk reserves in file and folder names (`ModifyFolderPayload.name` and the
 * items-POST `name` list): `< > : " / \\ | ? *`, backtick, control characters, and `¢ ™ $ ®`.
 */
const INVALID_NAME_PATTERN = /[<>:"/\\|?*`\u0000-\u001f¢™$®]/

/** The reserved characters as the model and user are told them. */
export const RESERVED_NAME_CHARACTERS = '< > : " / \\ | ? * ` ¢ ™ $ ® or control characters'

/** A trimmed file or folder name Autodesk accepts: 1 to 255 characters, no reserved characters. */
export function validDataManagementName(value: unknown, label: string): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name || name.length > 255 || INVALID_NAME_PATTERN.test(name)) {
    throw new Error(`${label} must be 1 to 255 characters without ${RESERVED_NAME_CHARACTERS}`)
  }
  return name
}

/** The URL path segment for a hub ID, reporting a blank one as a missing Hub ID. */
export function hubSegment(hubId: string | undefined): string {
  if (typeof hubId !== 'string' || !hubId.trim()) throw new Error('Hub ID is required')
  return encodeURIComponent(ensureDataManagementProjectId(hubId))
}

/** Whether a project lives in an ACC or BIM 360 hub, whose IDs carry the `b.` prefix. */
export function isBim360ProjectId(projectId: string): boolean {
  return ensureDataManagementProjectId(projectId).startsWith('b.')
}

/** A URL path segment for a Data Management URN (folder, item, or version ID). */
export function urnSegment(value: string | undefined, paramName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) throw new Error(`${paramName} is required`)
  return safeUrlPathSegment(trimmed, paramName)
}

/** The ID itself for a Data Management URN body field: trimmed, required. */
export function requireUrn(value: string | undefined, paramName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) throw new Error(`${paramName} is required`)
  return trimmed
}

/**
 * The project path for a `copyFrom` request. `copyFrom` applies only to ACC and BIM 360 Docs
 * (`b.` projects), so other projects are refused.
 */
export function copyableProjectPath(projectId: string): string {
  if (!isBim360ProjectId(projectId)) {
    throw new Error('Copying files is only available in ACC and BIM 360 projects')
  }
  return projectPath(projectId)
}

export function projectPath(projectId: string): string {
  return `/data/v1/projects/${encodeURIComponent(ensureDataManagementProjectId(projectId))}`
}

/** Request headers for a Data Management call. Data Management routes by hub: no region header. */
export function dataManagementHeaders(
  params: { accessToken: string; userId?: string },
  options: { json?: boolean } = {}
): Record<string, string> {
  return autodeskHeaders({
    accessToken: params.accessToken,
    regionHeader: false,
    userId: params.userId,
    ...(options.json ? { contentType: DATA_MANAGEMENT_CONTENT_TYPE } : {}),
  })
}

type QueryValue = string | number | boolean | readonly string[] | null | undefined

/** An APS URL with query params; arrays are comma-joined (Data Management reads them as OR). */
export function dataManagementUrl(path: string, query: Record<string, QueryValue> = {}): string {
  const url = new URL(autodeskApiUrl(path))
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    const text = Array.isArray(value) ? value.join(',') : String(value)
    if (text) url.searchParams.set(key, text)
  }
  return url.toString()
}

const FILTER_OPERATORS = ['lt', 'le', 'eq', 'ge', 'gt', 'starts', 'ends', 'contains'] as const

function filterValue(value: unknown, key: string): string {
  const values = Array.isArray(value) ? value : [value]
  const parts = values.map((entry) => {
    if (typeof entry === 'string') return entry.trim()
    if (typeof entry === 'number' || typeof entry === 'boolean') return String(entry)
    throw new Error(`Filter "${key}" must be a string, number, boolean, or an array of them`)
  })
  return parts.filter(Boolean).join(',')
}

/**
 * Data Management query params for the `filters` object: `{"lastModifiedTime-ge": "2025"}` becomes
 * `filter[lastModifiedTime]-ge=2025`. A JSON string is parsed first.
 *
 * @see https://aps.autodesk.com/en/docs/data/v2/overview/filtering/
 */
export function buildFilterQuery(filters: unknown): Record<string, string> {
  if (filters === undefined || filters === null || filters === '') return {}
  let parsed: unknown = filters
  if (typeof filters === 'string') {
    try {
      parsed = JSON.parse(filters)
    } catch {
      throw new Error('Filters must be a JSON object, e.g. {"fileType": "dwg"}')
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Filters must be a JSON object, e.g. {"fileType": "dwg"}')
  }
  const query: Record<string, string> = {}
  for (const [rawKey, value] of Object.entries(parsed)) {
    const trimmedKey = rawKey.trim()
    const apiForm = /^filter\[(.+)\](?:-([a-z]+))?$/.exec(trimmedKey)
    let field = apiForm ? `${apiForm[1]}${apiForm[2] ? `-${apiForm[2]}` : ''}` : trimmedKey
    let operator = ''
    const dash = field.lastIndexOf('-')
    const suffix = dash > 0 ? field.slice(dash + 1) : ''
    if ((FILTER_OPERATORS as readonly string[]).includes(suffix)) {
      operator = `-${suffix}`
      field = field.slice(0, dash)
    }
    if (!field || /[[\]\s]/.test(field)) throw new Error(`Invalid filter field "${rawKey}"`)
    const text = filterValue(value, rawKey)
    if (text) query[`filter[${field}]${operator}`] = text
  }
  return query
}

function boundedInteger(
  value: number | undefined,
  label: string,
  min: number,
  max: number
): number | undefined {
  if (value === undefined || value === null || (value as unknown) === '') return undefined
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label} must be a whole number from ${min} to ${max}`)
  }
  return number
}

/** `page[number]` / `page[limit]` query params for a Data Management list. */
export function pageQuery(params: {
  pageNumber?: number
  pageLimit?: number
}): Record<string, number | undefined> {
  return {
    'page[number]': boundedInteger(params.pageNumber, 'Page number', 0, Number.MAX_SAFE_INTEGER),
    'page[limit]': boundedInteger(params.pageLimit, 'Page limit', 1, MAX_PAGE_LIMIT),
  }
}

export function searchPageNumber(pageNumber: number | undefined): number | undefined {
  return boundedInteger(pageNumber, 'Page number', 0, MAX_SEARCH_PAGE_NUMBER)
}

/**
 * Whether another page exists, and its number. Data Management filters after paging, so a page can
 * be short or empty mid-list: only the absence of `links.next` ends it.
 */
export function pageOutput(body: unknown, pageNumber: unknown): AutodeskDocsPageOutput {
  const links = toRecord(toRecord(body).links)
  const hasMore = typeof toRecord(links.next).href === 'string'
  const current = Number(pageNumber)
  return { hasMore, nextPageNumber: hasMore ? (Number.isInteger(current) ? current : 0) + 1 : null }
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function bool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function relationshipId(relationships: Record<string, unknown>, name: string): string | null {
  return str(toRecord(toRecord(relationships[name]).data).id)
}

function webViewUrl(resource: Record<string, unknown>): string | null {
  return str(toRecord(toRecord(resource.links).webView).href)
}

function extensionOf(attributes: Record<string, unknown>) {
  const extension = toRecord(attributes.extension)
  return { type: str(extension.type), data: toRecord(extension.data) }
}

/** The `data` member of a JSON:API document as a record. */
export function resourceOf(body: unknown): Record<string, unknown> {
  return toRecord(toRecord(body).data)
}

/** The `data` array of a JSON:API document. */
export function resourcesOf(body: unknown): Record<string, unknown>[] {
  return toArray<unknown>(toRecord(body).data).map(toRecord)
}

/** The `included` array of a JSON:API document. */
export function includedOf(body: unknown): Record<string, unknown>[] {
  return toArray<unknown>(toRecord(body).included).map(toRecord)
}

export function mapHub(resource: Record<string, unknown>): AutodeskDocsHub {
  const attributes = toRecord(resource.attributes)
  return {
    id: String(resource.id ?? ''),
    name: str(attributes.name),
    region: str(attributes.region),
    extensionType: extensionOf(attributes).type,
  }
}

export function mapProject(resource: Record<string, unknown>): AutodeskDocsProject {
  const attributes = toRecord(resource.attributes)
  const relationships = toRecord(resource.relationships)
  const extension = extensionOf(attributes)
  return {
    id: String(resource.id ?? ''),
    name: str(attributes.name),
    scopes: toArray<unknown>(attributes.scopes).filter(
      (scope): scope is string => typeof scope === 'string'
    ),
    extensionType: extension.type,
    projectType: str(extension.data.projectType),
    hubId: relationshipId(relationships, 'hub'),
    rootFolderId: relationshipId(relationships, 'rootFolder'),
    webViewUrl: webViewUrl(resource),
  }
}

export function mapFolder(resource: Record<string, unknown>): AutodeskDocsFolder {
  const attributes = toRecord(resource.attributes)
  const extension = extensionOf(attributes)
  return {
    id: String(resource.id ?? ''),
    name: str(attributes.name),
    objectCount: num(attributes.objectCount),
    createTime: str(attributes.createTime),
    createUserId: str(attributes.createUserId),
    createUserName: str(attributes.createUserName),
    lastModifiedTime: str(attributes.lastModifiedTime),
    lastModifiedUserId: str(attributes.lastModifiedUserId),
    lastModifiedUserName: str(attributes.lastModifiedUserName),
    lastModifiedTimeRollup: str(attributes.lastModifiedTimeRollup),
    hidden: bool(attributes.hidden),
    path: str(attributes.path),
    extensionType: extension.type,
    folderType: str(extension.data.folderType),
    parentFolderId: relationshipId(toRecord(resource.relationships), 'parent'),
    webViewUrl: webViewUrl(resource),
  }
}

export function mapVersion(resource: Record<string, unknown>): AutodeskDocsVersion {
  const attributes = toRecord(resource.attributes)
  const relationships = toRecord(resource.relationships)
  const extension = extensionOf(attributes)
  return {
    id: String(resource.id ?? ''),
    name: str(attributes.name),
    displayName: str(attributes.displayName),
    versionNumber: num(attributes.versionNumber),
    mimeType: str(attributes.mimeType),
    fileType: str(attributes.fileType),
    storageSize: num(attributes.storageSize),
    createTime: str(attributes.createTime),
    createUserId: str(attributes.createUserId),
    createUserName: str(attributes.createUserName),
    lastModifiedTime: str(attributes.lastModifiedTime),
    lastModifiedUserId: str(attributes.lastModifiedUserId),
    lastModifiedUserName: str(attributes.lastModifiedUserName),
    extensionType: extension.type,
    extensionData: Object.keys(extension.data).length > 0 ? extension.data : null,
    itemId: relationshipId(relationships, 'item'),
    storageId: relationshipId(relationships, 'storage'),
    derivativesId: relationshipId(relationships, 'derivatives'),
    webViewUrl: webViewUrl(resource),
  }
}

/**
 * An item, with its tip version when the response includes it. For BIM 360 and ACC the item's
 * `displayName` is reserved, so `name` prefers the tip version's file name.
 */
export function mapItem(
  resource: Record<string, unknown>,
  included: Record<string, unknown>[] = []
): AutodeskDocsItem {
  const attributes = toRecord(resource.attributes)
  const relationships = toRecord(resource.relationships)
  const extension = extensionOf(attributes)
  const tipVersionId = relationshipId(relationships, 'tip')
  const tipResource = tipVersionId
    ? included.find((entry) => entry.type === 'versions' && entry.id === tipVersionId)
    : undefined
  const tipVersion = tipResource ? mapVersion(tipResource) : null
  const displayName = str(attributes.displayName)
  return {
    id: String(resource.id ?? ''),
    name: tipVersion?.name ?? displayName,
    displayName,
    createTime: str(attributes.createTime),
    createUserId: str(attributes.createUserId),
    createUserName: str(attributes.createUserName),
    lastModifiedTime: str(attributes.lastModifiedTime),
    lastModifiedUserId: str(attributes.lastModifiedUserId),
    lastModifiedUserName: str(attributes.lastModifiedUserName),
    lastModifiedTimeRollup: str(attributes.lastModifiedTimeRollup),
    hidden: bool(attributes.hidden),
    reserved: bool(attributes.reserved),
    reservedTime: str(attributes.reservedTime),
    reservedUserId: str(attributes.reservedUserId),
    reservedUserName: str(attributes.reservedUserName),
    extensionType: extension.type,
    description: str(extension.data.description),
    reviewState: str(extension.data.reviewState),
    pathInProject: str(attributes.pathInProject),
    parentFolderId: relationshipId(relationships, 'parent'),
    tipVersionId,
    webViewUrl: webViewUrl(resource),
    tipVersion,
  }
}

/** The extension types a new folder, item, and version use in a BIM 360 / ACC or other project. */
export function extensionTypes(projectId: string, kind: AutodeskDocsFolderKind = 'auto') {
  const bim360 = kind === 'auto' ? isBim360ProjectId(projectId) : kind === 'bim360'
  return bim360
    ? {
        folder: 'folders:autodesk.bim360:Folder',
        item: 'items:autodesk.bim360:File',
        version: 'versions:autodesk.bim360:File',
      }
    : {
        folder: 'folders:autodesk.core:Folder',
        item: 'items:autodesk.core:File',
        version: 'versions:autodesk.core:File',
      }
}

export const FOLDER_KIND_PARAM = {
  type: 'string',
  required: false,
  visibility: 'user-only',
  description:
    'Project type: auto (default; BIM 360 / ACC for "b." project IDs, core otherwise), bim360, or core',
} as const satisfies ToolParam

export function parseFolderKind(value: unknown): AutodeskDocsFolderKind {
  if (value === undefined || value === null || value === '') return 'auto'
  if (value === 'auto' || value === 'bim360' || value === 'core') return value
  throw new Error('Project type must be auto, bim360, or core')
}

/** A `storage` ID (`urn:adsk.objects:os.object:<bucketKey>/<objectKey>`) split into its OSS parts. */
export function parseStorageId(storageId: string): { bucketKey: string; objectKey: string } {
  const prefix = 'urn:adsk.objects:os.object:'
  if (!storageId.startsWith(prefix)) {
    throw new Error('Autodesk returned a storage location this tool does not recognize')
  }
  const rest = storageId.slice(prefix.length)
  const slash = rest.indexOf('/')
  const bucketKey = slash > 0 ? rest.slice(0, slash) : ''
  const objectKey = slash > 0 ? rest.slice(slash + 1) : ''
  if (!bucketKey || !objectKey) {
    throw new Error('Autodesk returned a storage location this tool does not recognize')
  }
  return { bucketKey, objectKey }
}

export const HUB_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Hub ID (b. for ACC / BIM 360 accounts, a. for Fusion)' },
  name: { type: 'string', description: 'Hub name', nullable: true },
  region: {
    type: 'string',
    description: 'Where the hub is stored: US, EMEA, AUS, CAN, DEU, IND, JPN, or GBR',
    nullable: true,
  },
  extensionType: {
    type: 'string',
    description:
      'Hub type, e.g. hubs:autodesk.bim360:Account (ACC / BIM 360) or hubs:autodesk.core:Hub (Fusion Team)',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>

export const PROJECT_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Project ID (b. prefixed for ACC / BIM 360)' },
  name: { type: 'string', description: 'Project name', nullable: true },
  scopes: { type: 'array', description: 'Project scopes', items: { type: 'string' } },
  extensionType: {
    type: 'string',
    description:
      'Project type, e.g. projects:autodesk.bim360:Project or projects:autodesk.core:Project',
    nullable: true,
  },
  projectType: {
    type: 'string',
    description: 'BIM360 or ACC; only set for BIM 360 and ACC projects',
    nullable: true,
  },
  hubId: { type: 'string', description: 'ID of the hub the project belongs to', nullable: true },
  rootFolderId: { type: 'string', description: 'ID of the project root folder', nullable: true },
  webViewUrl: {
    type: 'string',
    description: 'URL that opens the project in Autodesk',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>

export const FOLDER_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Folder ID (URN)' },
  name: { type: 'string', description: 'Folder name', nullable: true },
  objectCount: {
    type: 'number',
    description: 'Number of objects in the folder',
    nullable: true,
  },
  createTime: { type: 'string', description: 'When the folder was created', nullable: true },
  createUserId: { type: 'string', description: 'ID of the creator', nullable: true },
  createUserName: { type: 'string', description: 'Name of the creator', nullable: true },
  lastModifiedTime: { type: 'string', description: 'When the folder last changed', nullable: true },
  lastModifiedUserId: {
    type: 'string',
    description: 'ID of the last user to change it',
    nullable: true,
  },
  lastModifiedUserName: {
    type: 'string',
    description: 'Name of the last user to change it',
    nullable: true,
  },
  lastModifiedTimeRollup: {
    type: 'string',
    description: 'Latest change time of the folder or anything in it',
    nullable: true,
  },
  hidden: { type: 'boolean', description: 'Whether the folder is deleted', nullable: true },
  path: {
    type: 'string',
    description: 'Path of the folder within the project (Get Folder only)',
    nullable: true,
  },
  extensionType: {
    type: 'string',
    description: 'Folder type, e.g. folders:autodesk.bim360:Folder',
    nullable: true,
  },
  folderType: {
    type: 'string',
    description: 'ACC / BIM 360 folder kind: normal, plan, shared, recycle, or drawing',
    nullable: true,
  },
  parentFolderId: { type: 'string', description: 'ID of the parent folder', nullable: true },
  webViewUrl: {
    type: 'string',
    description: 'URL that opens the folder in Autodesk',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>

export const VERSION_OUTPUT_PROPERTIES = {
  id: {
    type: 'string',
    description:
      'Version ID (URN ending in ?version=N). Pass this (or derivativesId) to Model Derivative',
  },
  name: {
    type: 'string',
    description: 'File name of this version (the real file name in ACC / BIM 360)',
    nullable: true,
  },
  displayName: { type: 'string', description: 'Display name', nullable: true },
  versionNumber: { type: 'number', description: 'Version number', nullable: true },
  mimeType: { type: 'string', description: 'MIME type', nullable: true },
  fileType: { type: 'string', description: 'File extension, e.g. rvt or pdf', nullable: true },
  storageSize: { type: 'number', description: 'File size in bytes', nullable: true },
  createTime: { type: 'string', description: 'When the version was created', nullable: true },
  createUserId: { type: 'string', description: 'ID of the creator', nullable: true },
  createUserName: { type: 'string', description: 'Name of the creator', nullable: true },
  lastModifiedTime: {
    type: 'string',
    description: 'When the version last changed',
    nullable: true,
  },
  lastModifiedUserId: {
    type: 'string',
    description: 'ID of the last user to change it',
    nullable: true,
  },
  lastModifiedUserName: {
    type: 'string',
    description: 'Name of the last user to change it',
    nullable: true,
  },
  extensionType: {
    type: 'string',
    description: 'Version type, e.g. versions:autodesk.bim360:File',
    nullable: true,
  },
  extensionData: {
    type: 'json',
    description:
      'Product-specific version data; for ACC / BIM 360 files it can include processState and reviewState',
    nullable: true,
  },
  itemId: {
    type: 'string',
    description: 'ID of the item (file) this version belongs to',
    nullable: true,
  },
  storageId: {
    type: 'string',
    description: 'Storage object ID (urn:adsk.objects:os.object:...) holding the file bytes',
    nullable: true,
  },
  derivativesId: {
    type: 'string',
    description: 'Base64 URN to pass to Model Derivative for this version (or pass id)',
    nullable: true,
  },
  webViewUrl: {
    type: 'string',
    description: 'URL that opens the version in Autodesk',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>

export const ITEM_OUTPUT_PROPERTIES = {
  id: { type: 'string', description: 'Item ID (lineage URN)' },
  name: {
    type: 'string',
    description: 'File name: the tip version name when known, else the display name',
    nullable: true,
  },
  displayName: {
    type: 'string',
    description: 'Item display name (reserved in ACC / BIM 360; use name)',
    nullable: true,
  },
  createTime: { type: 'string', description: 'When the item was created', nullable: true },
  createUserId: { type: 'string', description: 'ID of the creator', nullable: true },
  createUserName: { type: 'string', description: 'Name of the creator', nullable: true },
  lastModifiedTime: { type: 'string', description: 'When the item last changed', nullable: true },
  lastModifiedUserId: {
    type: 'string',
    description: 'ID of the last user to change it',
    nullable: true,
  },
  lastModifiedUserName: {
    type: 'string',
    description: 'Name of the last user to change it',
    nullable: true,
  },
  lastModifiedTimeRollup: {
    type: 'string',
    description: 'Latest change time of the item or its versions',
    nullable: true,
  },
  hidden: { type: 'boolean', description: 'Whether the item is deleted', nullable: true },
  reserved: { type: 'boolean', description: 'Whether the item is locked', nullable: true },
  reservedTime: { type: 'string', description: 'When the item was locked', nullable: true },
  reservedUserId: { type: 'string', description: 'ID of the user who locked it', nullable: true },
  reservedUserName: {
    type: 'string',
    description: 'Name of the user who locked it',
    nullable: true,
  },
  extensionType: {
    type: 'string',
    description: 'Item type, e.g. items:autodesk.bim360:File',
    nullable: true,
  },
  description: {
    type: 'string',
    description: 'Item description (ACC / BIM 360 only)',
    nullable: true,
  },
  reviewState: {
    type: 'string',
    description: 'Review state (ACC / BIM 360 only)',
    nullable: true,
  },
  pathInProject: {
    type: 'string',
    description: 'Path within the project (only when requested, ACC / BIM 360)',
    nullable: true,
  },
  parentFolderId: { type: 'string', description: 'ID of the containing folder', nullable: true },
  tipVersionId: { type: 'string', description: 'ID of the latest version', nullable: true },
  webViewUrl: {
    type: 'string',
    description: 'URL that opens the item in Autodesk',
    nullable: true,
  },
  tipVersion: {
    type: 'json',
    description: 'Latest version, when the response includes it',
    nullable: true,
    properties: VERSION_OUTPUT_PROPERTIES,
  },
} as const satisfies Record<string, ToolOutputProperty>

export const PAGE_OUTPUTS = {
  hasMore: { type: 'boolean', description: 'Whether another page exists' },
  nextPageNumber: {
    type: 'number',
    description: 'Page number to request next, or null on the last page',
    nullable: true,
  },
} as const satisfies Record<string, ToolOutputProperty>
