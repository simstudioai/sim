import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { normalizeFoundryUrl } from '@/lib/palantir-foundry/instance-url'
import { ErrorExtractorId } from '@/tools/error-extractors'
import type {
  FoundryActionType,
  FoundryAttachment,
  FoundryDatasetFile,
  FoundryEdits,
  FoundryLinkType,
  FoundryObjectType,
  FoundryOntology,
  FoundryParameter,
  FoundryQueryType,
  FoundryScheduleRun,
  FoundryValidation,
} from '@/tools/palantir_foundry/types'
import type { OAuthConfig, OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

const DEFAULT_PAGE_SIZE = 100
const MAX_PAGE_SIZE = 1_000
const DEFAULT_ROW_LIMIT = 100
const MAX_ROW_LIMIT = 10_000

/** The selected credential supplies the token and the instance; a caller can never steer either. */
export const foundryOAuth = {
  required: true,
  provider: 'palantir-foundry',
  credentialKind: 'service-account',
  authoritativeParams: ['instanceUrl'],
} as const satisfies OAuthConfig

export const FOUNDRY_ERROR_EXTRACTOR = ErrorExtractorId.PALANTIR_FOUNDRY_ERRORS

export const foundryAuthParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Access token resolved from the selected Foundry credential',
  },
  instanceUrl: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Foundry address bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const ontologyParam = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Ontology API name or RID, from List Ontologies',
} as const satisfies ToolConfig['params'][string]

export const objectTypeParam = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Object type API name, from List Object Types',
} as const satisfies ToolConfig['params'][string]

export const primaryKeyParam = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Primary key value of the object',
} as const satisfies ToolConfig['params'][string]

export const selectParam = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: 'Comma-separated property API names to return; omit for all properties',
} as const satisfies ToolConfig['params'][string]

export const orderByParam = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: 'Comma-separated properties to sort by, e.g. status:asc,createdAt:desc',
} as const satisfies ToolConfig['params'][string]

export const whereParam = {
  type: 'json',
  required: false,
  visibility: 'user-or-llm',
  description:
    'Foundry filter, at most three levels deep, e.g. {"type":"and","value":[{"type":"eq","field":"status","value":"OPEN"},{"type":"gte","field":"createdAt","value":"2026-01-01T00:00:00Z"}]}. Types: eq, lt, lte, gt, gte, in, isNull, contains, containsAnyTerm, containsAllTerms, containsAllTermsInOrder, containsAllTermsInOrderPrefixLastTerm, and, or, not',
} as const satisfies ToolConfig['params'][string]

export const paginationParams = {
  pageSize: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: `Results per page, 1 to ${MAX_PAGE_SIZE} (default ${DEFAULT_PAGE_SIZE}); Foundry may return fewer`,
  },
  pageToken: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'nextPageToken from the previous page; keep every other input the same',
  },
} as const satisfies ToolConfig['params']

export const datasetRidParam = {
  type: 'string',
  required: true,
  visibility: 'user-or-llm',
  description: 'Dataset RID, e.g. ri.foundry.main.dataset.…',
} as const satisfies ToolConfig['params'][string]

export const branchNameParam = {
  type: 'string',
  required: false,
  visibility: 'user-or-llm',
  description: 'Dataset branch; defaults to the default branch, usually master',
} as const satisfies ToolConfig['params'][string]

const RETRY = { enabled: true, maxRetries: 3, initialDelayMs: 1_000, maxDelayMs: 30_000 } as const

/** Request settings every GET shares. */
export const foundryGet = {
  method: 'GET',
  headers: foundryHeaders,
  retry: { ...RETRY, retryIdempotentOnly: true },
  redirectPolicy: noCrossOriginCredentials,
} as const

/** A POST that only reads, so it is as safe to retry as a GET. */
export const foundryReadPost = {
  method: 'POST',
  headers: foundryHeaders,
  retry: RETRY satisfies ToolRetryConfig,
  redirectPolicy: noCrossOriginCredentials,
} as const

/** A POST that can change Foundry, so it is never repeated automatically. */
export const foundryWritePost = {
  method: 'POST',
  headers: foundryHeaders,
  redirectPolicy: noCrossOriginCredentials,
} as const

function noCrossOriginCredentials() {
  return { mode: 'standard', sendCredentialsOnCrossOriginRedirect: false } as const
}

function foundryHeaders(params: { accessToken: string }): Record<string, string> {
  return {
    Authorization: `Bearer ${params.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

/** Encodes one path segment. Primary keys and file paths may hold `/`, which Foundry expects encoded. */
export function segment(value: string, name: string): string {
  return safeUrlPathSegment(value, name, { allowSeparators: true })
}

type QueryValue = string | number | readonly string[] | undefined

/** Builds a Foundry v2 API URL from already-encoded path segments; a list repeats its key. */
export function foundryUrl(
  instanceUrl: string,
  path: string,
  query: Record<string, QueryValue> = {}
): string {
  const url = new URL(`${normalizeFoundryUrl(instanceUrl)}/api/v2${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    if (typeof value === 'object') for (const item of value) url.searchParams.append(key, item)
    else url.searchParams.set(key, String(value))
  }
  return url.toString()
}

export function ontologyPath(params: { ontology: string }): string {
  return `/ontologies/${segment(params.ontology, 'ontology')}`
}

export function objectTypePath(params: { ontology: string; objectType: string }): string {
  return `${ontologyPath(params)}/objectTypes/${segment(params.objectType, 'objectType')}`
}

export function objectsPath(params: { ontology: string; objectType: string }): string {
  return `${ontologyPath(params)}/objects/${segment(params.objectType, 'objectType')}`
}

/** A primary key is matched exactly, so surrounding whitespace is part of it. */
export function objectPath(params: {
  ontology: string
  objectType: string
  primaryKey: string
}): string {
  const key = safeUrlPathSegment(params.primaryKey, 'primaryKey', {
    allowSeparators: true,
    preserveWhitespace: true,
  })
  return `${objectsPath(params)}/${key}`
}

export function datasetPath(params: { datasetRid: string }): string {
  return `/datasets/${segment(params.datasetRid, 'datasetRid')}`
}

export function pagination(params: { pageSize?: number; pageToken?: string }) {
  const pageSize = params.pageSize ?? DEFAULT_PAGE_SIZE
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new Error(`pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}`)
  }
  return { pageSize, pageToken: params.pageToken?.trim() || undefined }
}

/** Splits a comma-separated name list; an agent may also send a real array. */
export function names(value: string | string[] | undefined): string[] {
  const items = Array.isArray(value) ? value : (value ?? '').split(',')
  return items.map((item) => item.trim()).filter(Boolean)
}

interface Ordering {
  field: string
  direction: 'asc' | 'desc'
}

/** Parses `status:asc,createdAt:desc`, also accepting Foundry's own `p.` and `properties.` prefixes. */
function orderings(value: string | undefined): Ordering[] {
  return names(value).map((item) => {
    const [name = '', direction = 'asc', ...rest] = item.split(':').map((part) => part.trim())
    const field = name.replace(/^(?:p|properties)\./, '')
    const normalized = direction.toLowerCase()
    if (!field || rest.length > 0 || (normalized !== 'asc' && normalized !== 'desc')) {
      throw new Error('orderBy must look like status:asc,createdAt:desc')
    }
    return { field, direction: normalized }
  })
}

/** The query-string form of {@link orderings} that Foundry's GET list endpoints take. */
export function orderByQuery(value: string | undefined): string | undefined {
  return (
    orderings(value)
      .map(({ field, direction }) => `p.${field}:${direction}`)
      .join(',') || undefined
  )
}

/** The body form of {@link orderings} for search, which can also rank by `relevance`. */
export function searchOrderBy(value: string | undefined) {
  if (value?.trim().toLowerCase() === 'relevance') return { orderType: 'relevance', fields: [] }
  const fields = orderings(value)
  return fields.length > 0 ? { fields } : undefined
}

export function rowLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_ROW_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ROW_LIMIT) {
    throw new Error(`rowLimit must be an integer from 1 to ${MAX_ROW_LIMIT}`)
  }
  return limit
}

function parseJson(value: unknown, name: string): unknown {
  if (typeof value !== 'string') return value
  if (!value.trim()) return undefined
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${name} must be valid JSON`)
  }
}

export function optionalJsonObject(
  value: unknown,
  name: string
): Record<string, unknown> | undefined {
  const parsed = parseJson(value, name) ?? undefined
  if (parsed === undefined) return undefined
  if (!isRecordLike(parsed)) throw new Error(`${name} must be a JSON object`)
  return parsed
}

export function optionalJsonObjects(value: unknown, name: string): Record<string, unknown>[] {
  const parsed = parseJson(value, name) ?? []
  if (!Array.isArray(parsed) || !parsed.every(isRecordLike)) {
    throw new Error(`${name} must be a JSON array of objects`)
  }
  return parsed
}

export function requiredJsonObjects(value: unknown, name: string): Record<string, unknown>[] {
  const objects = optionalJsonObjects(value, name)
  if (objects.length === 0) throw new Error(`${name} must contain at least one object`)
  return objects
}

export async function readRecord(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json()
  if (!isRecordLike(body)) throw new Error('Foundry returned an unexpected response')
  return body
}

/** Reads the `{ data, nextPageToken }` envelope every Foundry list endpoint returns. */
export async function readPage(response: Response): Promise<{
  data: Record<string, unknown>[]
  nextPageToken: string | null
  totalCount: number | null
}> {
  const body = await readRecord(response)
  if (!Array.isArray(body.data) || !body.data.every(isRecordLike)) {
    throw new Error('Foundry returned an unexpected list response')
  }
  return {
    data: body.data,
    nextPageToken: toStringOrNull(body.nextPageToken) || null,
    totalCount: longOrNull(body.totalCount),
  }
}

/** Foundry sends 64-bit integers as strings. */
export function longOrNull(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const parsed = value === '' ? Number.NaN : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function entries(value: unknown): [string, Record<string, unknown>][] {
  return Object.entries(toRecord(value)).map(([key, item]) => [key, toRecord(item)])
}

export function mapOntology(row: Record<string, unknown>): FoundryOntology {
  return {
    apiName: toStringOrNull(row.apiName),
    rid: toStringOrNull(row.rid),
    displayName: toStringOrNull(row.displayName),
    description: toStringOrNull(row.description),
  }
}

export function mapObjectType(row: Record<string, unknown>): FoundryObjectType {
  return {
    apiName: toStringOrNull(row.apiName),
    rid: toStringOrNull(row.rid),
    displayName: toStringOrNull(row.displayName),
    pluralDisplayName: toStringOrNull(row.pluralDisplayName),
    description: toStringOrNull(row.description),
    status: toStringOrNull(row.status),
    visibility: toStringOrNull(row.visibility),
    primaryKey: toStringOrNull(row.primaryKey),
    titleProperty: toStringOrNull(row.titleProperty),
  }
}

export function mapProperties(row: Record<string, unknown>) {
  return entries(row.properties).map(([apiName, property]) => ({
    apiName,
    displayName: toStringOrNull(property.displayName),
    description: toStringOrNull(property.description),
    dataType: property.dataType ?? null,
  }))
}

export function mapLinkType(row: Record<string, unknown>): FoundryLinkType {
  return {
    apiName: toStringOrNull(row.apiName),
    displayName: toStringOrNull(row.displayName),
    status: toStringOrNull(row.status),
    objectTypeApiName: toStringOrNull(row.objectTypeApiName),
    cardinality: toStringOrNull(row.cardinality),
    foreignKeyPropertyApiName: toStringOrNull(row.foreignKeyPropertyApiName),
  }
}

function mapParameters(value: unknown): FoundryParameter[] {
  return entries(value).map(([name, parameter]) => ({
    name,
    displayName: toStringOrNull(parameter.displayName),
    description: toStringOrNull(parameter.description),
    required: parameter.required === true,
    dataType: parameter.dataType ?? null,
  }))
}

export function mapActionType(row: Record<string, unknown>): FoundryActionType {
  return {
    apiName: toStringOrNull(row.apiName),
    rid: toStringOrNull(row.rid),
    displayName: toStringOrNull(row.displayName),
    description: toStringOrNull(row.toolDescription) ?? toStringOrNull(row.description),
    status: toStringOrNull(row.status),
    parameters: mapParameters(row.parameters),
  }
}

export function mapQueryType(row: Record<string, unknown>): FoundryQueryType {
  return {
    apiName: toStringOrNull(row.apiName),
    rid: toStringOrNull(row.rid),
    displayName: toStringOrNull(row.displayName),
    description: toStringOrNull(row.description),
    version: toStringOrNull(row.version),
    parameters: mapParameters(row.parameters),
    output: row.output ?? null,
  }
}

/** Flattens a validation result to the messages a caller can act on. */
export function mapValidation(value: unknown): FoundryValidation | null {
  if (!isRecordLike(value)) return null
  const criteria = Array.isArray(value.submissionCriteria) ? value.submissionCriteria : []
  return {
    result: toStringOrNull(value.result),
    failedCriteria: criteria
      .map(toRecord)
      .filter((criterion) => criterion.result === 'INVALID')
      .map(
        (criterion) =>
          toStringOrNull(criterion.configuredFailureMessage) ?? 'Submission criteria not met'
      ),
    invalidParameters: entries(value.parameters)
      .filter(([, parameter]) => parameter.result === 'INVALID')
      .map(([name, parameter]) => ({
        name,
        required: parameter.required === true,
        constraints: parameter.evaluatedConstraints ?? [],
      })),
  }
}

export function describeInvalid(validation: FoundryValidation): string {
  const parameters = validation.invalidParameters.map(({ name }) => name).join(', ')
  const reasons = [
    ...validation.failedCriteria,
    ...(parameters ? [`invalid parameters: ${parameters}`] : []),
  ]
  return `Foundry did not apply the action${reasons.length > 0 ? `: ${reasons.join('; ')}` : ''}`
}

/** Edits are itemized for ordinary actions; a large-scale action only names the types it touched. */
export function mapEdits(value: unknown): FoundryEdits | null {
  if (!isRecordLike(value)) return null
  return {
    type: toStringOrNull(value.type),
    edits: Array.isArray(value.edits) ? value.edits.map(toRecord) : [],
    addedObjectCount: longOrNull(value.addedObjectCount),
    modifiedObjectsCount: longOrNull(value.modifiedObjectsCount),
    deletedObjectsCount: longOrNull(value.deletedObjectsCount),
    addedLinksCount: longOrNull(value.addedLinksCount),
    deletedLinksCount: longOrNull(value.deletedLinksCount),
    editedObjectTypes: Array.isArray(value.editedObjectTypes)
      ? value.editedObjectTypes.map(String)
      : [],
  }
}

export function mapAttachment(row: Record<string, unknown>): FoundryAttachment {
  return {
    rid: toStringOrNull(row.rid),
    filename: toStringOrNull(row.filename),
    sizeBytes: longOrNull(row.sizeBytes),
    mediaType: toStringOrNull(row.mediaType),
  }
}

export function mapDatasetFile(row: Record<string, unknown>): FoundryDatasetFile {
  return {
    path: toStringOrNull(row.path),
    transactionRid: toStringOrNull(row.transactionRid),
    sizeBytes: longOrNull(row.sizeBytes),
    updatedTime: toStringOrNull(row.updatedTime),
  }
}

export function mapScheduleRun(row: Record<string, unknown>): FoundryScheduleRun {
  const result = toRecord(row.result)
  return {
    rid: toStringOrNull(row.rid),
    scheduleRid: toStringOrNull(row.scheduleRid),
    createdTime: toStringOrNull(row.createdTime),
    createdBy: toStringOrNull(row.createdBy),
    result: toStringOrNull(result.type),
    buildRid: toStringOrNull(result.buildRid),
    errorName: toStringOrNull(result.errorName),
    errorDescription: toStringOrNull(result.description),
  }
}

/** Turns a raw file response into the descriptor the executor stores. */
export async function readFile(response: Response, name: string) {
  const data = Buffer.from(await response.arrayBuffer())
  return {
    name,
    mimeType: response.headers.get('content-type') || 'application/octet-stream',
    data,
    size: data.length,
  }
}

const text = (description: string) =>
  ({ type: 'string', description, nullable: true }) as const satisfies OutputProperty
const count = (description: string) =>
  ({ type: 'number', description, nullable: true }) as const satisfies OutputProperty

export const NEXT_PAGE_OUTPUT = text('Token for the next page; null on the last page')
export const TOTAL_COUNT_OUTPUT = count('Objects matched across all pages')
export const OBJECTS_OUTPUT = {
  type: 'array',
  description: 'Objects keyed by property API name; properties with no value are absent',
  items: { type: 'object' },
} as const satisfies OutputProperty

export const ONTOLOGY_PROPERTIES = {
  apiName: text('Ontology API name'),
  rid: text('Ontology RID'),
  displayName: text('Display name'),
  description: text('Description'),
} satisfies Record<string, OutputProperty>

export const OBJECT_TYPE_PROPERTIES = {
  apiName: text('Object type API name'),
  rid: text('Object type RID'),
  displayName: text('Display name'),
  pluralDisplayName: text('Plural display name'),
  description: text('Description'),
  status: text('ACTIVE, ENDORSED, EXPERIMENTAL, or DEPRECATED'),
  visibility: text('NORMAL, PROMINENT, or HIDDEN'),
  primaryKey: text('API name of the primary key property'),
  titleProperty: text('API name of the title property'),
} satisfies Record<string, OutputProperty>

export const PROPERTY_PROPERTIES = {
  apiName: { type: 'string', description: 'Property API name' },
  displayName: text('Display name'),
  description: text('Description'),
  dataType: { type: 'json', description: 'Foundry data type, e.g. {"type":"string"}' },
} satisfies Record<string, OutputProperty>

export const LINK_TYPE_PROPERTIES = {
  apiName: text('Link type API name'),
  displayName: text('Display name'),
  status: text('ACTIVE, ENDORSED, EXPERIMENTAL, or DEPRECATED'),
  objectTypeApiName: text('Object type the link leads to'),
  cardinality: text('ONE or MANY'),
  foreignKeyPropertyApiName: text('Foreign key property on this object type, if it holds one'),
} satisfies Record<string, OutputProperty>

const PARAMETERS_OUTPUT = {
  type: 'array',
  description: 'Parameters it accepts',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Parameter ID to use as the key in parameters' },
      displayName: text('Display name'),
      description: text('Description'),
      required: { type: 'boolean', description: 'Whether a value is required' },
      dataType: { type: 'json', description: 'Foundry data type' },
    },
  },
} as const satisfies OutputProperty

export const ACTION_TYPE_PROPERTIES = {
  apiName: text('Action type API name'),
  rid: text('Action type RID'),
  displayName: text('Display name'),
  description: text('What the action does'),
  status: text('ACTIVE, ENDORSED, EXPERIMENTAL, or DEPRECATED'),
  parameters: PARAMETERS_OUTPUT,
} satisfies Record<string, OutputProperty>

export const QUERY_TYPE_PROPERTIES = {
  apiName: text('Query API name'),
  rid: text('Function RID'),
  displayName: text('Display name'),
  description: text('Description'),
  version: text('Function version'),
  parameters: PARAMETERS_OUTPUT,
  output: { type: 'json', description: 'Foundry data type the query returns' },
} satisfies Record<string, OutputProperty>

export const VALIDATION_OUTPUT = {
  type: 'object',
  description: 'Validation result',
  nullable: true,
  properties: {
    result: text('VALID or INVALID'),
    failedCriteria: {
      type: 'array',
      description: 'Messages of the submission criteria that failed',
      items: { type: 'string' },
    },
    invalidParameters: {
      type: 'array',
      description: 'Parameters that failed their constraints',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Parameter ID' },
          required: { type: 'boolean', description: 'Whether a value is required' },
          constraints: { type: 'json', description: 'Constraints Foundry evaluated' },
        },
      },
    },
  },
} as const satisfies OutputProperty

export const EDITS_OUTPUT = {
  type: 'object',
  description: 'Changes the action made, when requested',
  nullable: true,
  properties: {
    type: text('edits, or largeScaleEdits when only the edited types are reported'),
    edits: {
      type: 'array',
      description:
        'Each change: type (addObject, modifyObject, deleteObject, addLink, deleteLink) with its objectType and primaryKey, or its link sides',
      items: { type: 'object' },
    },
    addedObjectCount: count('Objects added'),
    modifiedObjectsCount: count('Objects modified'),
    deletedObjectsCount: count('Objects deleted'),
    addedLinksCount: count('Links added'),
    deletedLinksCount: count('Links deleted'),
    editedObjectTypes: {
      type: 'array',
      description: 'Object types touched by a large-scale action',
      items: { type: 'string' },
    },
  },
} as const satisfies OutputProperty

export const ATTACHMENT_PROPERTIES = {
  rid: text('Attachment RID'),
  filename: text('File name'),
  sizeBytes: count('Size in bytes'),
  mediaType: text('MIME type'),
} satisfies Record<string, OutputProperty>

export const DATASET_FILE_PROPERTIES = {
  path: text('File path inside the dataset'),
  transactionRid: text('Transaction that last changed the file'),
  sizeBytes: count('Size in bytes'),
  updatedTime: text('When the file was last updated'),
} satisfies Record<string, OutputProperty>

export const SCHEDULE_RUN_PROPERTIES = {
  rid: text('Schedule run RID'),
  scheduleRid: text('Schedule RID'),
  createdTime: text('When the run was created'),
  createdBy: text('User who started the run; null for automatic runs'),
  result: text('submitted, ignored (already up to date), or error; null while starting'),
  buildRid: text('Build the run started, for Get Build'),
  errorName: text('Error name when the run failed to start'),
  errorDescription: text('Error description when the run failed to start'),
} satisfies Record<string, OutputProperty>
