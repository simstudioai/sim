import { toBooleanFromInput } from '@sim/utils/coerce'
import { isRecordLike, toRecord } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import { normalizeTableauServerUrl, TABLEAU_API_VERSION } from '@/lib/tableau/server-url'
import { ErrorExtractorId } from '@/tools/error-extractors'
import { readJsonObject } from '@/tools/shared/json-param'
import type {
  TableauAuthParams,
  TableauBackgroundJob,
  TableauDataSource,
  TableauFileResponse,
  TableauFilterSortParams,
  TableauGroup,
  TableauJob,
  TableauPageParams,
  TableauPagination,
  TableauProject,
  TableauUser,
  TableauView,
  TableauWorkbook,
} from '@/tools/tableau/types'
import type {
  OAuthConfig,
  OutputProperty,
  ToolConfig,
  ToolResponse,
  ToolRetryConfig,
} from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** The selected credential fills the token, server, and site; a caller can never steer them. */
export const TABLEAU_OAUTH = {
  required: true,
  provider: 'tableau',
  credentialKind: 'service-account',
  authoritativeParams: ['instanceUrl', 'providerWorkspaceId'],
} as const satisfies OAuthConfig

export const TABLEAU_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Session token resolved from the selected Tableau credential',
  },
  instanceUrl: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Tableau server address bound to the selected credential',
  },
  providerWorkspaceId: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Tableau site ID bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const TABLEAU_PAGE_PARAMS = {
  pageSize: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page, from 1 to 1000 (default 100)',
  },
  pageNumber: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page to return, starting at 1 (default 1)',
  },
} as const satisfies ToolConfig['params']

export const TABLEAU_FILTER_SORT_PARAMS = {
  filter: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Filter expression as field:operator:value, joined with commas, e.g. name:eq:Sales or updatedAt:gte:2026-01-01T00:00:00Z',
  },
  sort: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Sort expression as field:asc or field:desc, joined with commas, e.g. name:asc',
  },
} as const satisfies ToolConfig['params']

export const TABLEAU_VIEW_FILTERS_PARAM = {
  viewFilters: {
    type: 'json',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Filters to apply to the view, as an object of field name to value, e.g. {"Region": "West", "Year": "2026"}. Separate several values for one field with commas',
  },
} as const satisfies ToolConfig['params']

export const TABLEAU_MAX_AGE_PARAM = {
  maxAge: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Longest time in minutes a cached render may be reused before Tableau renders again (minimum 1)',
  },
} as const satisfies ToolConfig['params']

const TABLEAU_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
} as const satisfies HttpRedirectPolicy

const TABLEAU_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

export function tableauHeaders(params: Pick<TableauAuthParams, 'accessToken'>) {
  return { 'X-Tableau-Auth': params.accessToken, Accept: 'application/json' }
}

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const TABLEAU_READ = {
  method: 'GET',
  headers: tableauHeaders,
  redirectPolicy: () => TABLEAU_REDIRECT_POLICY,
  retry: TABLEAU_RETRY,
} as const

/** A tool that changes something in Tableau sends JSON and is never retried. */
export const TABLEAU_WRITE = {
  headers: (params: Pick<TableauAuthParams, 'accessToken'>) => ({
    ...tableauHeaders(params),
    'Content-Type': 'application/json',
  }),
  redirectPolicy: () => TABLEAU_REDIRECT_POLICY,
} as const

/** A read-only POST, such as a Metadata API query: it sends JSON and is retried, as it changes nothing. */
export const TABLEAU_READ_POST = {
  ...TABLEAU_WRITE,
  method: 'POST',
  retry: { ...TABLEAU_RETRY, retryIdempotentOnly: false },
} as const

type TableauQuery = Record<string, string | number | undefined>

/** Percent-encodes the query, spaces as `%20` as Tableau's view filter examples show. */
function appendQuery(url: URL, query: TableauQuery): string {
  const pairs = Object.entries(query)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
  return pairs.length > 0 ? `${url.toString()}?${pairs.join('&')}` : url.toString()
}

/** A REST API URL on the credential's server and site: `/api/{version}/sites/{site}{path}`. */
export function tableauSiteUrl(
  params: Pick<TableauAuthParams, 'instanceUrl' | 'providerWorkspaceId'>,
  path: string,
  query: TableauQuery = {}
): string {
  const site = safeUrlPathSegment(params.providerWorkspaceId, 'site ID')
  const url = new URL(
    `${normalizeTableauServerUrl(params.instanceUrl)}/api/${TABLEAU_API_VERSION}/sites/${site}${path}`
  )
  return appendQuery(url, query)
}

/** The Metadata API's GraphQL endpoint on the credential's server. */
export function tableauMetadataUrl(params: Pick<TableauAuthParams, 'instanceUrl'>): string {
  return `${normalizeTableauServerUrl(params.instanceUrl)}/api/metadata/graphql`
}

/** A Tableau ID (LUID) as one URL path segment. */
export function tableauId(value: unknown, name: string): string {
  return safeUrlPathSegment(String(value ?? ''), name)
}

function integerInRange(value: unknown, name: string, min: number, max: number) {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}`)
  }
  return parsed
}

/** The documented paging query: page size 1 to 1000, page number from 1. */
export function tableauPageQuery(params: TableauPageParams) {
  return {
    pageSize: integerInRange(params.pageSize, 'Page size', 1, 1000),
    pageNumber: integerInRange(params.pageNumber, 'Page number', 1, Number.MAX_SAFE_INTEGER),
  }
}

/** The filter and sort expressions, trimmed; Tableau validates their grammar. */
export function tableauFilterSortQuery(params: TableauFilterSortParams) {
  return { filter: params.filter?.trim() || undefined, sort: params.sort?.trim() || undefined }
}

/** The allowed option matching `value` case-insensitively; blank is unset. */
export function tableauOption<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  name: string
): T | undefined {
  const typed = value?.trim().toLowerCase()
  if (!typed) return undefined
  const match = allowed.find((option) => option.toLowerCase() === typed)
  if (!match) throw new Error(`${name} must be one of: ${allowed.join(', ')}`)
  return match
}

/** `includeUsageStatistics=true` when asked for; Tableau's default leaves usage out. */
export function tableauUsageQuery(params: { includeUsageStatistics?: boolean | string }) {
  return {
    includeUsageStatistics: toBooleanFromInput(params.includeUsageStatistics) ? 'true' : undefined,
  }
}

/** The `maxAge` cache bound of an image or PDF render, in whole minutes from 1. */
export function tableauMaxAgeQuery(params: { maxAge?: number }) {
  return { maxAge: integerInRange(params.maxAge, 'Max age', 1, Number.MAX_SAFE_INTEGER) }
}

/**
 * View filters as `vf_<field>=<value>` query parameters. Each field name and value is
 * URL-encoded when the query is built.
 *
 * @see https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_concepts_filtering_and_sorting.htm#Filter-query-views
 */
export function tableauViewFilterQuery(value: unknown): TableauQuery {
  const filters = readJsonObject(value, 'View filters must be an object of field name to value')
  const query: TableauQuery = {}
  for (const [field, raw] of Object.entries(filters ?? {})) {
    const name = field.trim()
    if (!name) continue
    if (raw === undefined || raw === null) continue
    if (typeof raw === 'object') throw new Error(`View filter "${name}" must be text or a number`)
    query[`vf_${name}`] = String(raw)
  }
  return query
}

/**
 * The entries of a collection. Tableau converts its XML responses to JSON, so a collection may
 * arrive as an array, as `{ <item>: [...] }`, or as `{ <item>: {...} }` when it holds one entry.
 */
export function tableauItems(collection: unknown, item: string): Record<string, unknown>[] {
  const entries = Array.isArray(collection) ? collection : toRecord(collection)[item]
  const list = Array.isArray(entries) ? entries : isRecordLike(entries) ? [entries] : []
  return list.filter(isRecordLike)
}

function readText(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function readNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function readFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return null
}

function readTags(value: unknown): string[] {
  return tableauItems(value, 'tag')
    .map((tag) => readText(tag.label))
    .filter((label): label is string => Boolean(label))
}

function mapPagination(value: unknown): TableauPagination {
  const pagination = toRecord(value)
  return {
    pageNumber: readNumber(pagination.pageNumber),
    pageSize: readNumber(pagination.pageSize),
    totalAvailable: readNumber(pagination.totalAvailable),
  }
}

export function mapProject(raw: Record<string, unknown>): TableauProject {
  const owner = toRecord(raw.owner)
  const counts = toRecord(raw.contentCounts)
  return {
    id: readText(raw.id) ?? '',
    name: readText(raw.name),
    description: readText(raw.description),
    parentProjectId: readText(raw.parentProjectId),
    contentPermissions: readText(raw.contentPermissions),
    controllingPermissionsProjectId: readText(raw.controllingPermissionsProjectId),
    topLevelProject: readFlag(raw.topLevelProject),
    writeable: readFlag(raw.writeable),
    createdAt: readText(raw.createdAt),
    updatedAt: readText(raw.updatedAt),
    ownerId: readText(owner.id),
    ownerName: readText(owner.name),
    projectCount: readNumber(counts.projectCount),
    workbookCount: readNumber(counts.workbookCount),
    viewCount: readNumber(counts.viewCount),
    datasourceCount: readNumber(counts.datasourceCount),
  }
}

export function mapView(raw: Record<string, unknown>): TableauView {
  return {
    id: readText(raw.id) ?? '',
    name: readText(raw.name),
    contentUrl: readText(raw.contentUrl),
    viewUrlName: readText(raw.viewUrlName),
    createdAt: readText(raw.createdAt),
    updatedAt: readText(raw.updatedAt),
    workbookId: readText(toRecord(raw.workbook).id),
    ownerId: readText(toRecord(raw.owner).id),
    projectId: readText(toRecord(raw.project).id),
    totalViewCount: readNumber(toRecord(raw.usage).totalViewCount),
    tags: readTags(raw.tags),
  }
}

export function mapWorkbook(raw: Record<string, unknown>): TableauWorkbook {
  const project = toRecord(raw.project)
  const owner = toRecord(raw.owner)
  return {
    id: readText(raw.id) ?? '',
    name: readText(raw.name),
    description: readText(raw.description),
    contentUrl: readText(raw.contentUrl),
    webpageUrl: readText(raw.webpageUrl),
    showTabs: readFlag(raw.showTabs),
    size: readNumber(raw.size),
    createdAt: readText(raw.createdAt),
    updatedAt: readText(raw.updatedAt),
    encryptExtracts: readFlag(raw.encryptExtracts),
    defaultViewId: readText(raw.defaultViewId),
    projectId: readText(project.id),
    projectName: readText(project.name),
    ownerId: readText(owner.id),
    ownerName: readText(owner.name),
    tags: readTags(raw.tags),
  }
}

export function mapDataSource(raw: Record<string, unknown>): TableauDataSource {
  const project = toRecord(raw.project)
  return {
    id: readText(raw.id) ?? '',
    name: readText(raw.name),
    description: readText(raw.description),
    type: readText(raw.type),
    contentUrl: readText(raw.contentUrl),
    webpageUrl: readText(raw.webpageUrl),
    size: readNumber(raw.size),
    createdAt: readText(raw.createdAt),
    updatedAt: readText(raw.updatedAt),
    encryptExtracts: readFlag(raw.encryptExtracts),
    hasExtracts: readFlag(raw.hasExtracts),
    isCertified: readFlag(raw.isCertified),
    certificationNote: readText(raw.certificationNote),
    useRemoteQueryAgent: readFlag(raw.useRemoteQueryAgent),
    projectId: readText(project.id),
    projectName: readText(project.name),
    ownerId: readText(toRecord(raw.owner).id),
    tags: readTags(raw.tags),
  }
}

export function mapJob(raw: Record<string, unknown>): TableauJob {
  return {
    id: readText(raw.id) ?? '',
    mode: readText(raw.mode),
    type: readText(raw.type),
    progress: readNumber(raw.progress),
    finishCode: readNumber(raw.finishCode),
    createdAt: readText(raw.createdAt),
    updatedAt: readText(raw.updatedAt),
    completedAt: readText(raw.completedAt),
    statusNotes: tableauItems(raw.statusNotes, 'statusNote').map((note) => ({
      type: readText(note.type),
      value: readText(note.value),
      text: readText(note.text),
    })),
  }
}

export function mapBackgroundJob(raw: Record<string, unknown>): TableauBackgroundJob {
  return {
    id: readText(raw.id) ?? '',
    status: readText(raw.status),
    jobType: readText(raw.jobType),
    priority: readNumber(raw.priority),
    createdAt: readText(raw.createdAt),
    startedAt: readText(raw.startedAt),
    endedAt: readText(raw.endedAt),
  }
}

export function mapUser(raw: Record<string, unknown>): TableauUser {
  return {
    id: readText(raw.id) ?? '',
    name: readText(raw.name),
    fullName: readText(raw.fullName),
    email: readText(raw.email),
    siteRole: readText(raw.siteRole),
    lastLogin: readText(raw.lastLogin),
    externalAuthUserId: readText(raw.externalAuthUserId),
    authSetting: readText(raw.authSetting),
    idpConfigurationId: readText(raw.idpConfigurationId),
    language: readText(raw.language),
    locale: readText(raw.locale),
    domainName: readText(toRecord(raw.domain).name),
  }
}

export function mapGroup(raw: Record<string, unknown>): TableauGroup {
  const imported = toRecord(raw.import)
  return {
    id: readText(raw.id) ?? '',
    name: readText(raw.name),
    domainName: readText(toRecord(raw.domain).name),
    importDomainName: readText(imported.domainName),
    minimumSiteRole: readText(imported.siteRole),
    grantLicenseMode: readText(imported.grantLicenseMode),
  }
}

/** The refreshed workbook or data source a refresh job names. */
export function refreshTarget(raw: Record<string, unknown>, kind: 'workbook' | 'datasource') {
  const target = toRecord(toRecord(raw.extractRefreshJob)[kind])
  return { id: readText(target.id), name: readText(target.name) }
}

/** Reads a JSON response body as a record; a non-object body reads as empty. */
export async function readTableauJson(response: Response): Promise<Record<string, unknown>> {
  return toRecord(await response.json())
}

/** A rendered view (image or PDF) returned as an execution file. */
export async function readTableauFile(
  response: Response,
  name: string,
  mimeType: string
): Promise<TableauFileResponse> {
  const data = Buffer.from(await response.arrayBuffer())
  return { success: true, output: { file: { name, mimeType, data, size: data.length } } }
}

const nullableString = (description: string): OutputProperty => ({
  type: 'string',
  description,
  nullable: true,
})
const nullableNumber = (description: string): OutputProperty => ({
  type: 'number',
  description,
  nullable: true,
})
const nullableBoolean = (description: string): OutputProperty => ({
  type: 'boolean',
  description,
  nullable: true,
})
const TAGS_OUTPUT: OutputProperty = {
  type: 'array',
  description: 'Tag labels',
  items: { type: 'string', description: 'Tag label' },
}

const PAGINATION_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Paging details of this response',
  properties: {
    pageNumber: nullableNumber('Page returned'),
    pageSize: nullableNumber('Results per page'),
    totalAvailable: nullableNumber('Total results across all pages'),
  },
}

export const PROJECT_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Project ID' },
  name: nullableString('Project name'),
  description: nullableString('Project description'),
  parentProjectId: nullableString('ID of the parent project, for a nested project'),
  contentPermissions: nullableString(
    'How content permissions are managed, such as LockedToProject or ManagedByOwner'
  ),
  controllingPermissionsProjectId: nullableString('ID of the project whose permissions apply'),
  topLevelProject: nullableBoolean('Whether the project is at the top level'),
  writeable: nullableBoolean('Whether the signed-in user can write to the project'),
  createdAt: nullableString('When the project was created (UTC)'),
  updatedAt: nullableString('When the project was last updated (UTC)'),
  ownerId: nullableString('Owner user ID'),
  ownerName: nullableString('Owner username, when Tableau returns it'),
  projectCount: nullableNumber('Nested projects, when Tableau returns content counts'),
  workbookCount: nullableNumber('Workbooks, when Tableau returns content counts'),
  viewCount: nullableNumber('Views, when Tableau returns content counts'),
  datasourceCount: nullableNumber('Data sources, when Tableau returns content counts'),
}

export const VIEW_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'View ID' },
  name: nullableString('View name'),
  contentUrl: nullableString('Content URL, such as Finance/sheets/Overview'),
  viewUrlName: nullableString('Name of the view in its URL'),
  createdAt: nullableString('When the view was created (UTC)'),
  updatedAt: nullableString('When the view was last updated (UTC)'),
  workbookId: nullableString('ID of the workbook the view belongs to'),
  ownerId: nullableString('Owner user ID'),
  projectId: nullableString('ID of the project the view is in'),
  totalViewCount: nullableNumber('Total times the view was seen, when usage was requested'),
  tags: TAGS_OUTPUT,
}

export const WORKBOOK_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Workbook ID' },
  name: nullableString('Workbook name'),
  description: nullableString('Workbook description'),
  contentUrl: nullableString('Content URL of the workbook'),
  webpageUrl: nullableString('Link to the workbook in Tableau'),
  showTabs: nullableBoolean('Whether the workbook shows its views as tabs'),
  size: nullableNumber('Size in megabytes'),
  createdAt: nullableString('When the workbook was created (UTC)'),
  updatedAt: nullableString('When the workbook was last updated (UTC)'),
  encryptExtracts: nullableBoolean('Whether the workbook’s extracts are encrypted'),
  defaultViewId: nullableString('ID of the view the workbook opens to'),
  projectId: nullableString('ID of the project the workbook is in'),
  projectName: nullableString('Name of the project the workbook is in'),
  ownerId: nullableString('Owner user ID'),
  ownerName: nullableString('Owner username, when Tableau returns it'),
  tags: TAGS_OUTPUT,
}

export const DATA_SOURCE_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Data source ID' },
  name: nullableString('Data source name'),
  description: nullableString('Data source description'),
  type: nullableString('Connection type, such as excel-direct or snowflake'),
  contentUrl: nullableString('Content URL of the data source'),
  webpageUrl: nullableString('Link to the data source in Tableau'),
  size: nullableNumber('Size, when Tableau returns it'),
  createdAt: nullableString('When the data source was created (UTC)'),
  updatedAt: nullableString('When the data source was last updated (UTC)'),
  encryptExtracts: nullableBoolean('Whether the data source’s extracts are encrypted'),
  hasExtracts: nullableBoolean('Whether the data source has extracts'),
  isCertified: nullableBoolean('Whether the data source is certified'),
  certificationNote: nullableString('Certification note'),
  useRemoteQueryAgent: nullableBoolean('Whether the data source uses Tableau Bridge'),
  projectId: nullableString('ID of the project the data source is in'),
  projectName: nullableString('Name of the project the data source is in'),
  ownerId: nullableString('Owner user ID'),
  tags: TAGS_OUTPUT,
}

export const JOB_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Job ID' },
  mode: nullableString('Job mode, such as Asynchronous'),
  type: nullableString('Job type, such as RefreshExtract'),
  progress: nullableNumber('Percent complete'),
  finishCode: nullableNumber(
    'Result: 0 succeeded, 1 failed, 2 canceled (a Bridge refresh uses 0 for assigned, 3 for done)'
  ),
  createdAt: nullableString('When the job was created (UTC)'),
  updatedAt: nullableString('When the job was last updated (UTC)'),
  completedAt: nullableString('When the job finished (UTC)'),
  statusNotes: {
    type: 'array',
    description: 'Status notes Tableau recorded for the job',
    items: {
      type: 'object',
      properties: {
        type: nullableString('Note type, such as CountOfUsersProcessed'),
        value: nullableString('Value the note reports'),
        text: nullableString('Readable description of the note'),
      },
    },
  },
}

export const BACKGROUND_JOB_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Job ID' },
  status: nullableString('Job status, such as InProgress, Success, Failed, or Cancelled'),
  jobType: nullableString('Job type, such as refresh_extracts or run_flow'),
  priority: nullableNumber('Job priority'),
  createdAt: nullableString('When the job was created (UTC)'),
  startedAt: nullableString('When the job started (UTC)'),
  endedAt: nullableString('When the job ended (UTC)'),
}

export const USER_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'User ID' },
  name: nullableString('Username'),
  fullName: nullableString('Full name'),
  email: nullableString('Email address'),
  siteRole: nullableString(
    'Site role: Creator, Explorer, ExplorerCanPublish, ServerAdministrator, SiteAdministratorExplorer, SiteAdministratorCreator, Unlicensed, ReadOnly, or Viewer'
  ),
  lastLogin: nullableString('When the user last signed in (UTC)'),
  externalAuthUserId: nullableString('ID from the external single sign-on provider'),
  authSetting: nullableString('Authentication setting, when SAML or OpenID Connect is enabled'),
  idpConfigurationId: nullableString('Authentication configuration ID (Tableau Cloud)'),
  language: nullableString('Language code'),
  locale: nullableString('Locale code'),
  domainName: nullableString('Domain of the user, or its authentication type on Tableau Cloud'),
}

export const GROUP_PROPERTIES: Record<string, OutputProperty> = {
  id: { type: 'string', description: 'Group ID' },
  name: nullableString('Group name'),
  domainName: nullableString('Active Directory domain of the group, or local'),
  importDomainName: nullableString('Domain the group is imported from, when it is imported'),
  minimumSiteRole: nullableString('Site role granted to members on sign-in, when set'),
  grantLicenseMode: nullableString('When members get a license, such as onLogin, when set'),
}

interface TableauListToolSpec<P extends TableauAuthParams> {
  id: string
  name: string
  description: string
  /** The tool's own params, after the credential's, in the order they are listed. */
  params: ToolConfig['params']
  url: (params: P) => string
  /** Where the entries sit in Tableau's response, how each is mapped, and how it is output. */
  results: {
    output: string
    collection: string
    item: string
    /** Maps one entry; `params` carries what the URL already identifies, such as the workbook. */
    map: (raw: Record<string, unknown>, params?: P) => unknown
    description: string
    properties: Record<string, OutputProperty>
  }
  /** Whether the response is paged and so carries `pagination` (default true). */
  paged?: boolean
}

/** A read-only tool that lists one kind of Tableau content, one page at a time unless unpaged. */
export function tableauListTool<P extends TableauAuthParams, R extends ToolResponse>(
  spec: TableauListToolSpec<P>
): ToolConfig<P, R> {
  const { results, paged = true } = spec
  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    version: '1.0.0',
    effect: 'read',
    errorExtractor: ErrorExtractorId.TABLEAU_ERRORS,
    oauth: TABLEAU_OAUTH,
    params: { ...TABLEAU_AUTH_PARAMS, ...spec.params },
    request: { ...TABLEAU_READ, url: spec.url },
    transformResponse: async (response, params) => {
      const data = await readTableauJson(response)
      const entries = tableauItems(data[results.collection], results.item).map((raw) =>
        results.map(raw, params)
      )
      const output: Record<string, unknown> = { [results.output]: entries }
      if (paged) output.pagination = mapPagination(data.pagination)
      return { success: true, output } as R
    },
    outputs: {
      [results.output]: {
        type: 'array',
        description: results.description,
        items: { type: 'object', properties: results.properties },
      },
      ...(paged ? { pagination: PAGINATION_OUTPUT } : {}),
    },
  }
}
