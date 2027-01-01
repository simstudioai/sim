import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray, toRecordOrNull } from '@sim/utils/object'
import { normalizeLookerInstanceUrl } from '@/lib/looker/instance-url'
import type { OutputProperty, ToolConfig, ToolRetryConfig } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

/** Sim's ceiling on one page of a Looker list; Looker documents no maximum of its own. */
const MAX_PAGE_LIMIT = 1000
/** Page size sent when none is given, so a list never asks Looker for every match at once. */
const DEFAULT_PAGE_LIMIT = 100

export const lookerOAuth = {
  required: true,
  provider: 'looker',
  credentialKind: 'service-account',
  authoritativeParams: ['instanceUrl'],
} as const

export const lookerAuthParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Access token resolved from the selected Looker credential',
  },
  instanceUrl: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Looker API host bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const lookerPageParams = {
  limit: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: `Number of results to return, from 1 to ${MAX_PAGE_LIMIT} (default ${DEFAULT_PAGE_LIMIT})`,
  },
  offset: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Number of results to skip before the first one returned (default 0)',
  },
  sorts: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Fields to sort by, comma-separated; add " desc" for descending (e.g. "title desc")',
  },
} as const satisfies ToolConfig['params']

const redirectPolicy = () =>
  ({ mode: 'standard', sendCredentialsOnCrossOriginRedirect: false }) as const

const LOOKER_READ_RETRY = {
  enabled: true,
  maxRetries: 3,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  retryIdempotentOnly: true,
} as const satisfies ToolRetryConfig

/**
 * Looker takes its access token after the literal word `token`, not `Bearer`. A run that asks for
 * a text format accepts any response type, since its body is not JSON.
 */
export function lookerHeaders(
  params: { accessToken: string },
  accept = 'application/json'
): Record<string, string> {
  return {
    Authorization: `token ${params.accessToken}`,
    Accept: accept,
    'Content-Type': 'application/json',
  }
}

export const lookerReadRequest = {
  method: 'GET',
  headers: (params: { accessToken: string }) => lookerHeaders(params),
  retry: LOOKER_READ_RETRY,
  redirectPolicy,
} as const

/** Request settings for writes and query runs sent by POST, which are never retried. */
export const lookerWriteRequest = {
  method: 'POST',
  headers: (params: { accessToken: string }) => lookerHeaders(params),
  retry: { enabled: false },
  redirectPolicy,
} as const

type LookerUrlQuery = Record<string, string | number | boolean | undefined>

/** Builds a URL on the instance's Looker API 4.0, dropping blank query values. */
export function lookerUrl(instanceUrl: string, path: string, query: LookerUrlQuery = {}): string {
  const url = new URL(`${normalizeLookerInstanceUrl(instanceUrl)}/api/4.0${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === '') continue
    url.searchParams.set(key, String(value))
  }
  return url.toString()
}

/** One path segment from an ID or name param, encoded and refused when it would move the path. */
export function lookerSegment(value: unknown, label: string): string {
  if (typeof value !== 'string' && typeof value !== 'number')
    throw new Error(`${label} is required`)
  return safeUrlPathSegment(value, label)
}

/** Trimmed text, or undefined when blank. */
export function lookerText(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = String(value).trim()
  return text || undefined
}

/** A whole-number param in a range, or undefined when it was left out. */
export function lookerInteger(
  value: unknown,
  label: string,
  range: { min: number; max?: number }
): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const number = Number(value)
  if (!Number.isInteger(number) || number < range.min || (range.max && number > range.max)) {
    throw new Error(
      range.max
        ? `${label} must be a whole number from ${range.min} to ${range.max}`
        : `${label} must be a whole number of at least ${range.min}`
    )
  }
  return number
}

/** The `limit`, `offset`, and `sorts` query values of a paged search or list. */
export function lookerPageQuery(params: {
  limit?: number
  offset?: number
  sorts?: string
}): LookerUrlQuery {
  return {
    limit:
      lookerInteger(params.limit, 'Limit', { min: 1, max: MAX_PAGE_LIMIT }) ?? DEFAULT_PAGE_LIMIT,
    offset: lookerInteger(params.offset, 'Offset', { min: 0 }),
    sorts: lookerText(params.sorts),
  }
}

/** Parses a JSON response body, refusing anything that is not JSON. */
async function readLookerJson(response: Response): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('Looker returned an unexpected response')
  }
}

/** A JSON object response; anything else is refused. */
export async function readLookerRecord(response: Response): Promise<Record<string, unknown>> {
  const body = await readLookerJson(response)
  if (!isRecordLike(body)) throw new Error('Looker returned an unexpected response')
  return body
}

/** A JSON array response of objects; anything else is refused. */
export async function readLookerRecords(response: Response): Promise<Record<string, unknown>[]> {
  const body = await readLookerJson(response)
  if (!Array.isArray(body)) throw new Error('Looker returned an unexpected response')
  return body.map((entry) => {
    if (!isRecordLike(entry)) throw new Error('Looker returned an unexpected response')
    return entry
  })
}

function records(value: unknown): Record<string, unknown>[] {
  return toArray(value).filter(isRecordLike)
}

function strings(value: unknown): string[] {
  return toArray(value)
    .map((entry) => toStringOrNull(entry))
    .filter((entry) => entry !== null)
}

function nullableString(description: string): OutputProperty {
  return { type: 'string', description, nullable: true }
}
function nullableNumber(description: string): OutputProperty {
  return { type: 'number', description, nullable: true }
}
function nullableBoolean(description: string): OutputProperty {
  return { type: 'boolean', description, nullable: true }
}
function stringList(description: string): OutputProperty {
  return { type: 'array', description, items: { type: 'string', description } }
}

/** The fields a user shares with content it owns (`UserPublic`). */
function mapUserPublicFields(user: Record<string, unknown>) {
  return {
    id: toStringOrNull(user.id),
    firstName: toStringOrNull(user.first_name),
    lastName: toStringOrNull(user.last_name),
    displayName: toStringOrNull(user.display_name),
  }
}

function mapLookerUserPublic(value: unknown) {
  const user = toRecordOrNull(value)
  return user && mapUserPublicFields(user)
}

const USER_PUBLIC_PROPERTIES = {
  id: nullableString('User ID'),
  firstName: nullableString('First name'),
  lastName: nullableString('Last name'),
  displayName: nullableString('Full name'),
} satisfies Record<string, OutputProperty>

/** A Looker user account (`User`), without its credentials, sessions, and UI state. */
export function mapLookerUser(user: Record<string, unknown>) {
  return {
    ...mapUserPublicFields(user),
    email: toStringOrNull(user.email),
    isDisabled: toBooleanOrNull(user.is_disabled),
    isServiceAccount: toBooleanOrNull(user.is_service_account),
    serviceAccountName: toStringOrNull(user.service_account_name),
    isEmbedUser: toBooleanOrNull(user.is_embed_user),
    locale: toStringOrNull(user.locale),
    avatarUrl: toStringOrNull(user.avatar_url),
    homeFolderId: toStringOrNull(user.home_folder_id),
    personalFolderId: toStringOrNull(user.personal_folder_id),
    groupIds: strings(user.group_ids),
    roleIds: strings(user.role_ids),
    url: toStringOrNull(user.url),
  }
}

export const LOOKER_USER_PROPERTIES = {
  ...USER_PUBLIC_PROPERTIES,
  displayName: nullableString('Full name, when both first and last name are set'),
  email: nullableString('Email address, when the caller may see it'),
  isDisabled: nullableBoolean('Whether the account is disabled'),
  isServiceAccount: nullableBoolean('Whether this is a service account'),
  serviceAccountName: nullableString('Service account display name'),
  isEmbedUser: nullableBoolean('Whether this is an embed user'),
  locale: nullableString('Preferred locale'),
  avatarUrl: nullableString('Avatar image URL'),
  homeFolderId: nullableString('Home folder ID'),
  personalFolderId: nullableString('Personal folder ID'),
  groupIds: stringList('Group IDs'),
  roleIds: stringList('Role IDs'),
  url: nullableString('API link to this user'),
} satisfies Record<string, OutputProperty>

/** A folder (`Folder` or `FolderBase`), without the content lists it may embed. */
export function mapLookerFolder(folder: Record<string, unknown>) {
  return {
    id: toStringOrNull(folder.id),
    name: toStringOrNull(folder.name),
    parentId: toStringOrNull(folder.parent_id),
    creatorId: toStringOrNull(folder.creator_id),
    childCount: toNumberOrNull(folder.child_count),
    createdAt: toStringOrNull(folder.created_at),
    contentMetadataId: toStringOrNull(folder.content_metadata_id),
    isPersonal: toBooleanOrNull(folder.is_personal),
    isPersonalDescendant: toBooleanOrNull(folder.is_personal_descendant),
    isSharedRoot: toBooleanOrNull(folder.is_shared_root),
    isUsersRoot: toBooleanOrNull(folder.is_users_root),
    isEmbed: toBooleanOrNull(folder.is_embed),
  }
}

export const LOOKER_FOLDER_PROPERTIES = {
  id: nullableString('Folder ID'),
  name: nullableString('Folder name'),
  parentId: nullableString('Parent folder ID; null for a root folder'),
  creatorId: nullableString('ID of the user who created the folder'),
  childCount: nullableNumber('Number of child folders'),
  createdAt: nullableString('When the folder was created'),
  contentMetadataId: nullableString('Content metadata ID'),
  isPersonal: nullableBoolean("Whether this is a user's personal folder"),
  isPersonalDescendant: nullableBoolean("Whether it sits inside a user's personal folder"),
  isSharedRoot: nullableBoolean('Whether this is the root Shared folder'),
  isUsersRoot: nullableBoolean('Whether this is the root Users folder'),
  isEmbed: nullableBoolean('Whether this is an embed folder'),
} satisfies Record<string, OutputProperty>

function mapFolderRef(value: unknown) {
  const folder = toRecordOrNull(value)
  return folder && { id: toStringOrNull(folder.id), name: toStringOrNull(folder.name) }
}

const FOLDER_REF: OutputProperty = {
  type: 'object',
  description: 'Folder holding it',
  nullable: true,
  properties: { id: nullableString('Folder ID'), name: nullableString('Folder name') },
}

function mapModelRef(value: unknown) {
  const model = toRecordOrNull(value)
  return model && { id: toStringOrNull(model.id), label: toStringOrNull(model.label) }
}

const MODEL_REF: OutputProperty = {
  type: 'object',
  description: 'LookML model it uses',
  nullable: true,
  properties: { id: nullableString('Model name'), label: nullableString('Model label') },
}

/** A query definition (`Query`), without the UI-only `vis_config` and `filter_config`. */
export function mapLookerQuery(query: Record<string, unknown>) {
  return {
    id: toStringOrNull(query.id),
    model: toStringOrNull(query.model),
    view: toStringOrNull(query.view),
    fields: strings(query.fields),
    pivots: strings(query.pivots),
    fillFields: strings(query.fill_fields),
    filters: toRecordOrNull(query.filters),
    filterExpression: toStringOrNull(query.filter_expression),
    sorts: strings(query.sorts),
    limit: toStringOrNull(query.limit),
    columnLimit: toStringOrNull(query.column_limit),
    total: toBooleanOrNull(query.total),
    rowTotal: toStringOrNull(query.row_total),
    subtotals: strings(query.subtotals),
    dynamicFields: toStringOrNull(query.dynamic_fields),
    queryTimezone: toStringOrNull(query.query_timezone),
    slug: toStringOrNull(query.slug),
    shareUrl: toStringOrNull(query.share_url),
    expandedShareUrl: toStringOrNull(query.expanded_share_url),
    url: toStringOrNull(query.url),
    hasTableCalculations: toBooleanOrNull(query.has_table_calculations),
  }
}

export const LOOKER_QUERY_PROPERTIES = {
  id: nullableString('Query ID'),
  model: nullableString('LookML model'),
  view: nullableString('Explore name'),
  fields: stringList('Fields selected'),
  pivots: stringList('Pivoted fields'),
  fillFields: stringList('Fill fields'),
  filters: {
    type: 'json',
    description: 'Filters, keyed by field name with Looker filter expressions as values',
    nullable: true,
  },
  filterExpression: nullableString('Custom filter expression'),
  sorts: stringList('Sorts, such as "orders.count desc"'),
  limit: nullableString('Row limit'),
  columnLimit: nullableString('Column limit'),
  total: nullableBoolean('Whether column totals are computed'),
  rowTotal: nullableString('Row total setting'),
  subtotals: stringList('Fields with subtotals'),
  dynamicFields: nullableString('Custom fields and table calculations, as JSON text'),
  queryTimezone: nullableString('Time zone the query runs in'),
  slug: nullableString('Query slug'),
  shareUrl: nullableString('Short share URL'),
  expandedShareUrl: nullableString('Expanded share URL'),
  url: nullableString('Explore URL for the query'),
  hasTableCalculations: nullableBoolean('Whether it has table calculations'),
} satisfies Record<string, OutputProperty>

/** A dashboard summary from a search (`Dashboard`), without its elements, filters, and layouts. */
export function mapLookerDashboard(dashboard: Record<string, unknown>) {
  return {
    id: toStringOrNull(dashboard.id),
    title: toStringOrNull(dashboard.title),
    description: toStringOrNull(dashboard.description),
    folderId: toStringOrNull(dashboard.folder_id),
    folder: mapFolderRef(dashboard.folder),
    model: mapModelRef(dashboard.model),
    userId: toStringOrNull(dashboard.user_id),
    userName: toStringOrNull(dashboard.user_name),
    slug: toStringOrNull(dashboard.slug),
    hidden: toBooleanOrNull(dashboard.hidden),
    readonly: toBooleanOrNull(dashboard.readonly),
    deleted: toBooleanOrNull(dashboard.deleted),
    queryTimezone: toStringOrNull(dashboard.query_timezone),
    refreshInterval: toStringOrNull(dashboard.refresh_interval),
    createdAt: toStringOrNull(dashboard.created_at),
    updatedAt: toStringOrNull(dashboard.updated_at),
    lastViewedAt: toStringOrNull(dashboard.last_viewed_at),
    viewCount: toNumberOrNull(dashboard.view_count),
    favoriteCount: toNumberOrNull(dashboard.favorite_count),
    url: toStringOrNull(dashboard.url),
  }
}

export const LOOKER_DASHBOARD_PROPERTIES = {
  id: nullableString('Dashboard ID (a number for user-defined dashboards, model::name for LookML)'),
  title: nullableString('Title'),
  description: nullableString('Description'),
  folderId: nullableString('Folder ID'),
  folder: FOLDER_REF,
  model: MODEL_REF,
  userId: nullableString('ID of the user who created it'),
  userName: nullableString('Name of the user who created it'),
  slug: nullableString('Content slug'),
  hidden: nullableBoolean('Whether it is hidden'),
  readonly: nullableBoolean('Whether it is read-only'),
  deleted: nullableBoolean('Whether it is soft-deleted'),
  queryTimezone: nullableString('Time zone its queries run in by default'),
  refreshInterval: nullableString('Refresh interval, such as "2 hours"'),
  createdAt: nullableString('When it was created'),
  updatedAt: nullableString('When it was last updated'),
  lastViewedAt: nullableString('When it was last viewed in Looker'),
  viewCount: nullableNumber('Number of views in Looker'),
  favoriteCount: nullableNumber('Number of times favorited'),
  url: nullableString('Relative URL of the dashboard'),
} satisfies Record<string, OutputProperty>

/**
 * The dashboard filters a tile listens to (`result_maker.filterables[].listen[]`), each with the
 * tile field it filters. Looker sets these per tile, so a filter on the same Explore may still not
 * apply to a tile.
 */
function mapTileFilterListens(element: Record<string, unknown>) {
  const resultMaker = toRecordOrNull(element.result_maker)
  return records(resultMaker?.filterables).flatMap((filterable) =>
    records(filterable.listen).map((listen) => ({
      dashboardFilterName: toStringOrNull(listen.dashboard_filter_name),
      field: toStringOrNull(listen.field),
    }))
  )
}

/** A dashboard tile (`DashboardElement`): its title, type, text, what it runs, and its filters. */
function mapLookerDashboardElement(element: Record<string, unknown>) {
  const query = toRecordOrNull(element.query)
  return {
    id: toStringOrNull(element.id),
    title: toStringOrNull(element.title),
    type: toStringOrNull(element.type),
    lookId: toStringOrNull(element.look_id),
    queryId: toStringOrNull(element.query_id),
    query: query && mapLookerQuery(query),
    filterListens: mapTileFilterListens(element),
    resultMakerId: toStringOrNull(element.result_maker_id),
    titleText: toStringOrNull(element.title_text),
    subtitleText: toStringOrNull(element.subtitle_text),
    bodyText: toStringOrNull(element.body_text),
    noteText: toStringOrNull(element.note_text),
  }
}

/** A dashboard filter (`DashboardFilter`). */
function mapLookerDashboardFilter(filter: Record<string, unknown>) {
  return {
    id: toStringOrNull(filter.id),
    name: toStringOrNull(filter.name),
    title: toStringOrNull(filter.title),
    type: toStringOrNull(filter.type),
    defaultValue: toStringOrNull(filter.default_value),
    model: toStringOrNull(filter.model),
    explore: toStringOrNull(filter.explore),
    dimension: toStringOrNull(filter.dimension),
    required: toBooleanOrNull(filter.required),
    allowMultipleValues: toBooleanOrNull(filter.allow_multiple_values),
  }
}

export function mapLookerDashboardDetail(dashboard: Record<string, unknown>) {
  return {
    ...mapLookerDashboard(dashboard),
    elements: records(dashboard.dashboard_elements).map(mapLookerDashboardElement),
    filters: records(dashboard.dashboard_filters).map(mapLookerDashboardFilter),
  }
}

export const LOOKER_DASHBOARD_DETAIL_PROPERTIES = {
  ...LOOKER_DASHBOARD_PROPERTIES,
  elements: {
    type: 'array',
    description: 'Tiles on the dashboard',
    items: {
      type: 'object',
      properties: {
        id: nullableString('Element ID'),
        title: nullableString('Title'),
        type: nullableString('Element type, such as vis, text, or button'),
        lookId: nullableString('ID of the Look it shows'),
        queryId: nullableString('ID of the query it runs'),
        query: {
          type: 'object',
          description: 'Query it runs',
          nullable: true,
          properties: LOOKER_QUERY_PROPERTIES,
        },
        filterListens: {
          type: 'array',
          description:
            'Dashboard filters this tile listens to; a filter not listed here does not apply to it',
          items: {
            type: 'object',
            properties: {
              dashboardFilterName: nullableString('Name of the dashboard filter'),
              field: nullableString('Tile field the filter value is applied to'),
            },
          },
        },
        resultMakerId: nullableString('Result maker ID'),
        titleText: nullableString('Text tile title'),
        subtitleText: nullableString('Text tile subtitle'),
        bodyText: nullableString('Text tile body'),
        noteText: nullableString('Note text'),
      },
    },
  },
  filters: {
    type: 'array',
    description: 'Dashboard filters',
    items: {
      type: 'object',
      properties: {
        id: nullableString('Filter ID'),
        name: nullableString('Filter name'),
        title: nullableString('Filter title'),
        type: nullableString('Filter type: date, number, string, or field'),
        defaultValue: nullableString('Default value'),
        model: nullableString('Model, for a field filter'),
        explore: nullableString('Explore, for a field filter'),
        dimension: nullableString('Dimension, for a field filter'),
        required: nullableBoolean('Whether a value is required to run the dashboard'),
        allowMultipleValues: nullableBoolean('Whether it takes several values'),
      },
    },
  },
} satisfies Record<string, OutputProperty>

/** A Look (`Look`), without its embed and Excel links. */
export function mapLookerLook(look: Record<string, unknown>) {
  return {
    id: toStringOrNull(look.id),
    title: toStringOrNull(look.title),
    description: toStringOrNull(look.description),
    folderId: toStringOrNull(look.folder_id),
    folder: mapFolderRef(look.folder),
    model: mapModelRef(look.model),
    queryId: toStringOrNull(look.query_id),
    userId: toStringOrNull(look.user_id),
    userName: toStringOrNull(look.user_name),
    public: toBooleanOrNull(look.public),
    publicUrl: toStringOrNull(look.public_url),
    shortUrl: toStringOrNull(look.short_url),
    deleted: toBooleanOrNull(look.deleted),
    createdAt: toStringOrNull(look.created_at),
    updatedAt: toStringOrNull(look.updated_at),
    lastViewedAt: toStringOrNull(look.last_viewed_at),
    viewCount: toNumberOrNull(look.view_count),
    favoriteCount: toNumberOrNull(look.favorite_count),
  }
}

export const LOOKER_LOOK_PROPERTIES = {
  id: nullableString('Look ID'),
  title: nullableString('Title'),
  description: nullableString('Description'),
  folderId: nullableString('Folder ID'),
  folder: FOLDER_REF,
  model: MODEL_REF,
  queryId: nullableString('ID of the query the Look runs'),
  userId: nullableString('ID of the user who created it'),
  userName: nullableString('Name of the user who created it'),
  public: nullableBoolean('Whether it is public'),
  publicUrl: nullableString('Public URL, when public'),
  shortUrl: nullableString('Short URL'),
  deleted: nullableBoolean('Whether it is soft-deleted'),
  createdAt: nullableString('When it was created'),
  updatedAt: nullableString('When it was last updated'),
  lastViewedAt: nullableString('When it was last viewed in Looker'),
  viewCount: nullableNumber('Number of views in Looker'),
  favoriteCount: nullableNumber('Number of times favorited'),
} satisfies Record<string, OutputProperty>

/** A scheduled plan (`ScheduledPlan`), with destinations but never their secret parameters. */
export function mapLookerScheduledPlan(plan: Record<string, unknown>) {
  return {
    id: toStringOrNull(plan.id),
    name: toStringOrNull(plan.name),
    title: toStringOrNull(plan.title),
    contentTitle: toStringOrNull(plan.content_title),
    enabled: toBooleanOrNull(plan.enabled),
    userId: toStringOrNull(plan.user_id),
    user: mapLookerUserPublic(plan.user),
    lookId: toStringOrNull(plan.look_id),
    dashboardId: toStringOrNull(plan.dashboard_id),
    lookmlDashboardId: toStringOrNull(plan.lookml_dashboard_id),
    queryId: toStringOrNull(plan.query_id),
    filtersString: toStringOrNull(plan.filters_string),
    crontab: toStringOrNull(plan.crontab),
    datagroup: toStringOrNull(plan.datagroup),
    timezone: toStringOrNull(plan.timezone),
    runOnce: toBooleanOrNull(plan.run_once),
    runAsRecipient: toBooleanOrNull(plan.run_as_recipient),
    requireResults: toBooleanOrNull(plan.require_results),
    requireNoResults: toBooleanOrNull(plan.require_no_results),
    requireChange: toBooleanOrNull(plan.require_change),
    sendAllResults: toBooleanOrNull(plan.send_all_results),
    includeLinks: toBooleanOrNull(plan.include_links),
    destinations: records(plan.scheduled_plan_destination).map((destination) => ({
      id: toStringOrNull(destination.id),
      type: toStringOrNull(destination.type),
      format: toStringOrNull(destination.format),
      address: toStringOrNull(destination.address),
      applyFormatting: toBooleanOrNull(destination.apply_formatting),
      applyVis: toBooleanOrNull(destination.apply_vis),
      message: toStringOrNull(destination.message),
    })),
    createdAt: toStringOrNull(plan.created_at),
    updatedAt: toStringOrNull(plan.updated_at),
    nextRunAt: toStringOrNull(plan.next_run_at),
    lastRunAt: toStringOrNull(plan.last_run_at),
    lastRunStatus: toStringOrNull(plan.last_run_status),
  }
}

export const LOOKER_SCHEDULED_PLAN_PROPERTIES = {
  id: nullableString('Scheduled plan ID'),
  name: nullableString('Name'),
  title: nullableString('Title'),
  contentTitle: nullableString('Title of the Look, dashboard, or Explore it delivers'),
  enabled: nullableBoolean('Whether it is enabled'),
  userId: nullableString('ID of the user who owns it'),
  user: {
    type: 'object',
    description: 'User who owns it',
    nullable: true,
    properties: USER_PUBLIC_PROPERTIES,
  },
  lookId: nullableString('Look it delivers'),
  dashboardId: nullableString('Dashboard it delivers'),
  lookmlDashboardId: nullableString('LookML dashboard it delivers'),
  queryId: nullableString('Query it delivers'),
  filtersString: nullableString('Filters it runs the content with, as a query string'),
  crontab: nullableString('Cron schedule'),
  datagroup: nullableString('Datagroup that triggers it, instead of a cron schedule'),
  timezone: nullableString('Time zone of the cron schedule'),
  runOnce: nullableBoolean('Whether it runs only once'),
  runAsRecipient: nullableBoolean('Whether it runs as each email recipient'),
  requireResults: nullableBoolean('Deliver only when there are results'),
  requireNoResults: nullableBoolean('Deliver only when there are no results'),
  requireChange: nullableBoolean('Deliver only when the results changed'),
  sendAllResults: nullableBoolean('Whether it sends all results, ignoring the row limit'),
  includeLinks: nullableBoolean('Whether it includes links back to Looker'),
  destinations: {
    type: 'array',
    description: 'Where it delivers',
    items: {
      type: 'object',
      properties: {
        id: nullableString('Destination ID'),
        type: nullableString('Destination type: email, webhook, s3, or sftp'),
        format: nullableString('Data format sent'),
        address: nullableString('Email address or URL'),
        applyFormatting: nullableBoolean('Whether values are formatted'),
        applyVis: nullableBoolean('Whether visualization options are applied'),
        message: nullableString('Message included in emails'),
      },
    },
  },
  createdAt: nullableString('When it was created'),
  updatedAt: nullableString('When it was last updated'),
  nextRunAt: nullableString('When it runs next'),
  lastRunAt: nullableString('When it last ran'),
  lastRunStatus: nullableString('Status of the last run'),
} satisfies Record<string, OutputProperty>

/** A LookML model (`LookmlModel`) and the Explores it offers. */
export function mapLookerModel(model: Record<string, unknown>) {
  return {
    name: toStringOrNull(model.name),
    label: toStringOrNull(model.label),
    projectName: toStringOrNull(model.project_name),
    hasContent: toBooleanOrNull(model.has_content),
    allowedDbConnectionNames: strings(model.allowed_db_connection_names),
    unlimitedDbConnections: toBooleanOrNull(model.unlimited_db_connections),
    explores: records(model.explores).map((explore) => ({
      name: toStringOrNull(explore.name),
      label: toStringOrNull(explore.label),
      description: toStringOrNull(explore.description),
      groupLabel: toStringOrNull(explore.group_label),
      hidden: toBooleanOrNull(explore.hidden),
    })),
  }
}

export const LOOKER_MODEL_PROPERTIES = {
  name: nullableString('Model name'),
  label: nullableString('Model label'),
  projectName: nullableString('LookML project holding it'),
  hasContent: nullableBoolean('Whether the model has LookML content'),
  allowedDbConnectionNames: stringList('Database connections it may use'),
  unlimitedDbConnections: nullableBoolean('Whether it may use every connection'),
  explores: {
    type: 'array',
    description: 'Explores in the model',
    items: {
      type: 'object',
      properties: {
        name: nullableString('Explore name'),
        label: nullableString('Explore label'),
        description: nullableString('Description'),
        groupLabel: nullableString('Menu group label'),
        hidden: nullableBoolean('Whether it is hidden'),
      },
    },
  },
} satisfies Record<string, OutputProperty>

/** One field of an Explore (`LookmlModelExploreField`): what a query names and how. */
function mapExploreField(field: Record<string, unknown>) {
  return {
    name: toStringOrNull(field.name),
    label: toStringOrNull(field.label),
    labelShort: toStringOrNull(field.label_short),
    description: toStringOrNull(field.description),
    type: toStringOrNull(field.type),
    category: toStringOrNull(field.category),
    view: toStringOrNull(field.view),
    viewLabel: toStringOrNull(field.view_label),
    dimensionGroup: toStringOrNull(field.dimension_group),
    fieldGroupLabel: toStringOrNull(field.field_group_label),
    hidden: toBooleanOrNull(field.hidden),
    isNumeric: toBooleanOrNull(field.is_numeric),
    isTimeframe: toBooleanOrNull(field.is_timeframe),
    primaryKey: toBooleanOrNull(field.primary_key),
    canFilter: toBooleanOrNull(field.can_filter),
    sortable: toBooleanOrNull(field.sortable),
    valueFormatName: toStringOrNull(field.value_format_name),
    tags: strings(field.tags),
    synonyms: strings(field.synonyms),
  }
}

const EXPLORE_FIELD_LIST: (description: string) => OutputProperty = (description) => ({
  type: 'array',
  description,
  items: {
    type: 'object',
    properties: {
      name: nullableString('Field name to use in queries, such as "orders.count"'),
      label: nullableString('Label, with the view label'),
      labelShort: nullableString('Label, without the view label'),
      description: nullableString('Description'),
      type: nullableString('LookML type'),
      category: nullableString('dimension, measure, filter, or parameter'),
      view: nullableString('View it belongs to'),
      viewLabel: nullableString('Label of its view'),
      dimensionGroup: nullableString('Dimension group it belongs to'),
      fieldGroupLabel: nullableString('Field group label'),
      hidden: nullableBoolean('Whether it is hidden'),
      isNumeric: nullableBoolean('Whether its values are numbers'),
      isTimeframe: nullableBoolean('Whether its values are times'),
      primaryKey: nullableBoolean('Whether it is a primary key'),
      canFilter: nullableBoolean('Whether it can be filtered on'),
      sortable: nullableBoolean('Whether it can be sorted'),
      valueFormatName: nullableString('Named value format'),
      tags: stringList('Tags from the model'),
      synonyms: stringList('Synonyms for the field'),
    },
  },
})

function mapNameValues(value: unknown) {
  return records(value).map((entry) => ({
    name: toStringOrNull(entry.name),
    value: toStringOrNull(entry.value),
  }))
}

const NAME_VALUE_LIST: (description: string) => OutputProperty = (description) => ({
  type: 'array',
  description,
  items: {
    type: 'object',
    properties: { name: nullableString('Field name'), value: nullableString('Filter value') },
  },
})

/** An Explore (`LookmlModelExplore`) and the fields a query can use. */
export function mapLookerExplore(explore: Record<string, unknown>) {
  const fields = toRecordOrNull(explore.fields) ?? {}
  return {
    id: toStringOrNull(explore.id),
    name: toStringOrNull(explore.name),
    label: toStringOrNull(explore.label),
    title: toStringOrNull(explore.title),
    description: toStringOrNull(explore.description),
    modelName: toStringOrNull(explore.model_name),
    viewName: toStringOrNull(explore.view_name),
    projectName: toStringOrNull(explore.project_name),
    connectionName: toStringOrNull(explore.connection_name),
    dialectName: toStringOrNull(explore.dialect_name),
    groupLabel: toStringOrNull(explore.group_label),
    hidden: toBooleanOrNull(explore.hidden),
    tags: strings(explore.tags),
    alwaysFilter: mapNameValues(explore.always_filter),
    conditionallyFilter: mapNameValues(explore.conditionally_filter),
    joins: records(explore.joins).map((join) => ({
      name: toStringOrNull(join.name),
      from: toStringOrNull(join.from),
      type: toStringOrNull(join.type),
      relationship: toStringOrNull(join.relationship),
      viewLabel: toStringOrNull(join.view_label),
    })),
    dimensions: records(fields.dimensions).map(mapExploreField),
    measures: records(fields.measures).map(mapExploreField),
    filters: records(fields.filters).map(mapExploreField),
    parameters: records(fields.parameters).map(mapExploreField),
  }
}

export const LOOKER_EXPLORE_PROPERTIES = {
  id: nullableString('Model and Explore name, such as "thelook::orders"'),
  name: nullableString('Explore name'),
  label: nullableString('Label'),
  title: nullableString('Title'),
  description: nullableString('Description'),
  modelName: nullableString('Model name'),
  viewName: nullableString('Base view name'),
  projectName: nullableString('LookML project'),
  connectionName: nullableString('Database connection'),
  dialectName: nullableString('SQL dialect'),
  groupLabel: nullableString('Menu group label'),
  hidden: nullableBoolean('Whether it is hidden'),
  tags: stringList('Tags from the model'),
  alwaysFilter: NAME_VALUE_LIST('Filters every query on it must include'),
  conditionallyFilter: NAME_VALUE_LIST('Filters required unless another named filter is set'),
  joins: {
    type: 'array',
    description: 'Views joined into the Explore',
    items: {
      type: 'object',
      properties: {
        name: nullableString('Join name'),
        from: nullableString('View joined'),
        type: nullableString('Join type: left_outer, full_outer, inner, or cross'),
        relationship: nullableString('many_to_one, one_to_one, one_to_many, or many_to_many'),
        viewLabel: nullableString('View label shown for it'),
      },
    },
  },
  dimensions: EXPLORE_FIELD_LIST('Dimensions'),
  measures: EXPLORE_FIELD_LIST('Measures'),
  filters: EXPLORE_FIELD_LIST('Filter-only fields'),
  parameters: EXPLORE_FIELD_LIST('Parameters'),
} satisfies Record<string, OutputProperty>

/** A SQL Runner query (`SqlQuery`). */
export function mapLookerSqlQuery(query: Record<string, unknown>) {
  const connection = toRecordOrNull(query.connection)
  return {
    slug: toStringOrNull(query.slug),
    sql: toStringOrNull(query.sql),
    modelName: toStringOrNull(query.model_name),
    connectionName: connection && toStringOrNull(connection.name),
    creator: mapLookerUserPublic(query.creator),
    runCount: toNumberOrNull(query.run_count),
    lastRunAt: toStringOrNull(query.last_run_at),
    lastRuntime: toNumberOrNull(query.last_runtime),
    browserLimit: toNumberOrNull(query.browser_limit),
    exploreUrl: toStringOrNull(query.explore_url),
  }
}

export const LOOKER_SQL_QUERY_PROPERTIES = {
  slug: nullableString('SQL Runner query slug, used to run it'),
  sql: nullableString('SQL text'),
  modelName: nullableString('Model whose connection it uses'),
  connectionName: nullableString('Database connection it runs on'),
  creator: {
    type: 'object',
    description: 'User who created it',
    nullable: true,
    properties: USER_PUBLIC_PROPERTIES,
  },
  runCount: nullableNumber('Number of times it has run'),
  lastRunAt: nullableString('When it last ran'),
  lastRuntime: nullableNumber('Seconds the last run took'),
  browserLimit: nullableNumber('Rows SQL Runner shows in the browser'),
  exploreUrl: nullableString('Explore URL for the query'),
} satisfies Record<string, OutputProperty>
