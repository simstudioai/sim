import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { validateServiceNowInstanceUrl } from '@/lib/core/security/input-validation'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { isImageExtractionEnabled } from '@/lib/knowledge/documents/image-extraction-policy'
import { fetchWithRetry } from '@/lib/knowledge/documents/secure-fetch.server'
import { VALIDATE_RETRY_OPTIONS } from '@/lib/knowledge/documents/utils'
import {
  getArticleImage,
  listArticleImages,
  type ListedRecord,
  matchArticleImageHash,
  parseArticleImageId,
} from '@/connectors/servicenow/article-images'
import { DEFAULT_MAX_ITEMS, servicenowConnectorMeta } from '@/connectors/servicenow/meta'
import type { ConnectorConfig, ExternalDocument, ExternalDocumentList } from '@/connectors/types'
import {
  decodeHtmlEntities,
  htmlToPlainText,
  looksLikeHtml,
  parseTagDate,
} from '@/connectors/utils'

const logger = createLogger('ServiceNowConnector')

const PAGE_SIZE = 100

/** Newest first; `sys_id` fixes the order of records saved in the same second, so none falls between pages. */
const NEWEST_FIRST = 'ORDERBYDESCsys_updated_on^ORDERBYsys_id'

/** How far past an apparent end to look for a readable record: the Table API's own default limit. */
const END_PROBE_ROWS = 10_000

/** Caps the probe's body: 10,000 `sys_id`s in the `display_value=all` shape are about 1 MB. */
const END_PROBE_MAX_BYTES = 4 * 1024 * 1024

/** What an article's own document and those of its images say about it, besides the body. */
const KB_DETAIL_FIELDS =
  'sys_id,short_description,workflow_state,kb_category,kb_knowledge_base,number,author,sys_created_by,sys_updated_by,sys_updated_on,sys_created_on'
const KB_FIELDS = `${KB_DETAIL_FIELDS},text,wiki`
const INCIDENT_FIELDS =
  'sys_id,number,short_description,description,state,priority,category,assigned_to,opened_by,close_notes,resolution_notes,sys_created_by,sys_updated_by,sys_updated_on,sys_created_on'

/** How many records to reread at most for ones saved during the listing. */
const MAX_REREAD_RECORDS = 1_000

/**
 * ServiceNow sys_id whitelist: 32-character lowercase hex strings.
 *
 * The encoded query language uses `^` as the AND separator and `^OR` as the
 * OR separator with no escape syntax, so any user-supplied value interpolated
 * into a `sysparm_query` clause must be validated up front. Path-based
 * fetches (`/api/now/table/{table}/{sys_id}`) likewise treat the sys_id as a
 * URL path segment and must be constrained to safe characters.
 */
const SYS_ID_PATTERN = /^[a-f0-9]{32}$/i
const NUMERIC_ID_PATTERN = /^\d+$/
/**
 * Reject characters that have meaning in a ServiceNow encoded query
 * (`^` is the operator separator; control chars and quotes can break the
 * URL). All other Unicode characters — including accented letters used in
 * categories like "Général" or "Ação" — are allowed.
 */
const KB_CATEGORY_DISALLOWED = /[\^"'`\u0000-\u001f\u007f]/
const VALID_WORKFLOW_STATES = new Set(['published', 'draft', 'review', 'retired', 'outdated'])

/**
 * The single KB workflow state that means "removed from view".
 *
 * `retired` is the documented end of a knowledge article's lifecycle: the row is
 * never deleted from `kb_knowledge`, it just stops appearing in knowledge search
 * and portal views. It is therefore the only state safe to drop implicitly.
 *
 * `outdated` is deliberately NOT in this set. It marks a superseded version when
 * a new version is published, but ServiceNow also moves an article to `outdated`
 * once it passes its `valid_to` date — and that record is still the latest
 * version of the article, not a historical snapshot. Excluding `outdated` would
 * therefore make deletion reconciliation hard-delete live customer content.
 */
const REMOVED_FROM_VIEW_KB_WORKFLOW_STATE = 'retired'

/**
 * Decides whether a `kb_knowledge` record should be ingested.
 *
 * `GET /api/now/table/kb_knowledge` applies no implicit state filter, so retired
 * articles keep appearing in every full listing, keep getting upserted, and
 * never fall out via deletion reconciliation (which removes only documents
 * absent from the listing). This guard drops them.
 *
 * The implicit exclusion applies ONLY when the connector config leaves
 * `workflowState` unset. Any explicit selection — including `all` ("All States")
 * and `retired` itself — is the user's stated intent and is honoured verbatim,
 * with no client-side filtering layered on top of the server-side
 * `sysparm_query` clause built by {@link buildKBQuery}.
 *
 * Fail-open by design: only an EXPLICIT `retired` state excludes a record. A
 * missing, empty, non-string or unrecognised state (`pending retirement`, a
 * customer-defined state) is kept, because a wrongful exclusion would make
 * reconciliation hard-delete a still-current article. For the same reason the
 * exclusion is applied client-side rather than as an encoded-query `!=` clause:
 * ServiceNow's negative operators have inconsistently reported behaviour for
 * empty field values, and a server-side filter that silently dropped rows with
 * no `workflow_state` would purge them.
 *
 * Known and accepted consequence: no `latest=true` filter is applied, so when an
 * instance runs the knowledge versioning plugin, superseded versions are still
 * ingested as separate documents (each prior version is its own `kb_knowledge`
 * row with its own sys_id). Filtering on `latest` is not safe generally —
 * instances without versioning enabled do not populate the field reliably, and a
 * missing/false value there would purge current articles.
 */
export function shouldIngestKBArticle(
  article: Record<string, unknown>,
  configuredWorkflowState?: unknown
): boolean {
  if (typeof configuredWorkflowState === 'string' && configuredWorkflowState.trim()) {
    return true
  }

  const state = rawValue(article.workflow_state)?.trim().toLowerCase()
  if (!state) return true
  return state !== REMOVED_FROM_VIEW_KB_WORKFLOW_STATE
}

/**
 * The object form a field takes under `sysparm_display_value=all`.
 *
 * Under `all` the Table API wraps EVERY column — not just reference and choice
 * fields, and explicitly including `sys_id` — in `{ display_value, value }`.
 * Reference fields carry an additional `link`, and `display_value` is `null`
 * rather than `""` when the field is empty.
 */
interface ServiceNowFieldObject {
  value?: string
  display_value?: string | null
  link?: string
}

/**
 * A field as it may arrive from the Table API.
 *
 * Both shapes must be tolerated: this connector requests
 * `sysparm_display_value=all` (object form), but plain strings are what the
 * same endpoint returns under `true`/`false`, and are still what a record
 * fetched without the parameter looks like. Every read therefore goes through
 * {@link rawValue} or {@link displayValue}, never through a direct field access.
 */
type ServiceNowField = string | ServiceNowFieldObject | null | undefined

interface ServiceNowRecord {
  sys_id: ServiceNowField
  sys_updated_on?: ServiceNowField
  sys_created_on?: ServiceNowField
  sys_created_by?: ServiceNowField
  sys_updated_by?: ServiceNowField
}

interface KBArticle extends ServiceNowRecord {
  short_description?: ServiceNowField
  text?: ServiceNowField
  wiki?: ServiceNowField
  workflow_state?: ServiceNowField
  kb_category?: ServiceNowField
  kb_knowledge_base?: ServiceNowField
  number?: ServiceNowField
  author?: ServiceNowField
}

interface Incident extends ServiceNowRecord {
  number?: ServiceNowField
  short_description?: ServiceNowField
  description?: ServiceNowField
  state?: ServiceNowField
  priority?: ServiceNowField
  category?: ServiceNowField
  assigned_to?: ServiceNowField
  opened_by?: ServiceNowField
  close_notes?: ServiceNowField
  resolution_notes?: ServiceNowField
}

/**
 * Normalizes and validates the ServiceNow instance URL.
 *
 * Prepends https:// if the scheme is missing, then enforces a ServiceNow-owned
 * domain allowlist to prevent SSRF — the instance URL is user-controlled and was
 * previously fetched server-side with no validation.
 *
 * The result is reduced to the URL's origin. Users routinely paste a full
 * console URL (`https://acme.service-now.com/nav_to.do?uri=...`, a `/kb_view.do`
 * link, or a trailing slash); every Table API path is built by appending
 * `/api/now/table/...`, so any surviving path, query or fragment would produce
 * a 404. `URL.origin` also lower-cases the host and drops the default port.
 */
function resolveServiceNowInstanceUrl(rawUrl: string): string {
  let url = (rawUrl ?? '').trim()
  if (url && !/^https?:\/\//i.test(url)) {
    url = `https://${url}`
  }
  const validation = validateServiceNowInstanceUrl(url)
  if (!validation.isValid) {
    throw new Error(validation.error || 'Invalid instance URL')
  }
  return new URL(validation.sanitized ?? url).origin
}

/**
 * Builds the HTTP Basic auth header from the username and the API key/password.
 *
 * The username is validated here rather than only in `validateConfig`, because
 * `listDocuments`/`getDocument` run against a stored `sourceConfig` that may
 * have been written after validation. A missing username would otherwise be
 * encoded as the literal `undefined:<key>` and surface as an opaque 401, and a
 * username containing `:` cannot be represented in Basic auth at all (RFC 7617
 * splits on the first colon).
 */
function buildAuthHeader(accessToken: string, sourceConfig: Record<string, unknown>): string {
  const username = sourceConfig.username
  if (typeof username !== 'string' || !username.trim()) {
    throw new Error('ServiceNow username is required')
  }
  if (username.includes(':')) {
    throw new Error('ServiceNow username cannot contain a colon')
  }
  const encoded = Buffer.from(`${username.trim()}:${accessToken}`).toString('base64')
  return `Basic ${encoded}`
}

/**
 * Coerces the user-supplied `maxItems` into a usable positive integer.
 *
 * A non-numeric value would otherwise make `maxItems` `NaN`, which poisons every
 * downstream comparison: `sysparm_limit` becomes `NaN` and the cap is never
 * seen to be reached.
 */
function resolveMaxItems(value: unknown): number {
  const parsed = Math.floor(Number(value))
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_ITEMS
  return parsed
}

/** What a page needs from the pages before it to notice records moving past them. */
interface ListingEvidence {
  /** The `X-Total-Count` of the page before. */
  total: number
  /** The raw `sys_updated_on` of the first record read, the newest when the listing started. */
  newestUpdate?: string
}

/** The evidence saved with this cursor, absent on the first page or when an older version saved it. */
function readListingEvidence(syncContext?: Record<string, unknown>): ListingEvidence | undefined {
  const state = syncContext?.listingState
  if (!isRecordLike(state) || typeof state.total !== 'number') return undefined
  return {
    total: state.total,
    newestUpdate: typeof state.newestUpdate === 'string' ? state.newestUpdate : undefined,
  }
}

/** A record's `sys_updated_on` in the raw form, which sorts as text in time order. */
function rawUpdatedOn(record: Record<string, unknown>): string | undefined {
  const value = rawValue(record.sys_updated_on)
  return value && SERVICENOW_DATETIME_PATTERN.test(value) ? value : undefined
}

/** The `YYYY-MM-DD HH:mm:ss` shape a glide_date_time takes in its raw form. */
const SERVICENOW_DATETIME_PATTERN = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/

/**
 * Parses a ServiceNow raw datetime (`sys_updated_on`) into a `Date`.
 *
 * Raw glide_date_time values come back as `YYYY-MM-DD HH:mm:ss` in **UTC** (only
 * `display_value` is shifted into the API user's timezone), and every read here
 * goes through {@link rawValue}, which prefers `value`. `new Date()` treats that
 * space-separated, zone-less form as *local* time, so passing it straight to
 * `parseTagDate` skews the tag by the host's UTC offset. Appending the explicit
 * `Z` fixes it; anything not matching the ServiceNow shape falls back to the
 * shared parser.
 */
function parseServiceNowDate(value: unknown): Date | undefined {
  if (typeof value === 'string') {
    const match = SERVICENOW_DATETIME_PATTERN.exec(value.trim())
    if (match) {
      const date = new Date(`${match[1]}T${match[2]}Z`)
      return Number.isNaN(date.getTime()) ? undefined : date
    }
  }
  return parseTagDate(value)
}

/**
 * Calls the ServiceNow Table API. `maxBytes` caps a body read only for its row count.
 */
async function serviceNowApiGet(
  instanceUrl: string,
  tableName: string,
  authHeader: string,
  params: Record<string, string>,
  options: { retryOptions?: Parameters<typeof fetchWithRetry>[2]; maxBytes?: number } = {}
): Promise<{ result: Record<string, unknown>[]; totalCount?: number }> {
  const queryParams = new URLSearchParams(params)
  const url = `${instanceUrl}/api/now/table/${tableName}?${queryParams.toString()}`

  const response = await fetchWithRetry(
    url,
    {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
    },
    options.retryOptions
  )

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error')
    throw new Error(`ServiceNow API error (${response.status}): ${errorText}`)
  }

  const data = (
    options.maxBytes === undefined
      ? await response.json()
      : await readResponseJsonWithLimit(response, {
          maxBytes: options.maxBytes,
          label: 'ServiceNow listing probe',
        })
  ) as { result?: Record<string, unknown>[] }

  const totalCountHeader = response.headers.get('X-Total-Count')?.trim()
  return {
    result: Array.isArray(data.result) ? data.result : [],
    totalCount:
      totalCountHeader && NUMERIC_ID_PATTERN.test(totalCountHeader)
        ? Number(totalCountHeader)
        : undefined,
  }
}

/**
 * Fetches a single ServiceNow record by sys_id via the path-based Table API
 * endpoint (`GET /api/now/table/{tableName}/{sys_id}`), which returns a
 * `{ result: <record> }` object rather than the array shape returned by the
 * list endpoint. Returns `null` when the record is not found (404).
 */
async function serviceNowApiGetById(
  instanceUrl: string,
  tableName: string,
  sysId: string,
  authHeader: string,
  params: Record<string, string>,
  retryOptions?: Parameters<typeof fetchWithRetry>[2]
): Promise<Record<string, unknown> | null> {
  const queryParams = new URLSearchParams(params)
  const queryString = queryParams.toString()
  const url = `${instanceUrl}/api/now/table/${tableName}/${sysId}${queryString ? `?${queryString}` : ''}`

  const response = await fetchWithRetry(
    url,
    {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
    },
    retryOptions
  )

  if (response.status === 404) {
    return null
  }

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'Unknown error')
    throw new Error(`ServiceNow API error (${response.status}): ${errorText}`)
  }

  const data = (await response.json()) as { result?: Record<string, unknown> }
  return data.result ?? null
}

/**
 * Accepts a record that carries a usable sys_id in either wire shape.
 *
 * Both listing and single-record fetches send `sysparm_display_value=all`, under
 * which `sys_id` arrives as `{ display_value, value }` rather than as a plain
 * string, so a `typeof === 'string'` test would reject every record. Normalising
 * through {@link rawValue} accepts the object form and still accepts the plain
 * string form returned when the parameter is absent or set to `true`/`false`.
 * `rawValue` returns `undefined` for an empty string, so a non-empty result is
 * exactly the original intent: reject records with no usable sys_id.
 */
function isServiceNowRecord(record: unknown): record is ServiceNowRecord & Record<string, unknown> {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    return false
  }
  return Boolean(rawValue((record as Record<string, unknown>).sys_id))
}

/**
 * Extracts a display value from a field that may be a string or a reference object.
 * When sysparm_display_value=true, fields are plain strings.
 * When sysparm_display_value=all, fields are objects with display_value/value.
 * This helper normalises both shapes.
 */
function displayValue(field: unknown): string | undefined {
  if (typeof field === 'string') return field || undefined
  if (field && typeof field === 'object') {
    const obj = field as Record<string, unknown>
    if ('display_value' in obj && typeof obj.display_value === 'string') {
      return obj.display_value || undefined
    }
    if ('value' in obj && typeof obj.value === 'string') {
      return obj.value || undefined
    }
  }
  return undefined
}

/**
 * Extracts the raw value from a field that may be a string or an object
 * returned by sysparm_display_value=all. Prefers `value` over `display_value`
 * so that coded values (e.g. state "1") are preserved for mapping functions.
 */
function rawValue(field: unknown): string | undefined {
  if (typeof field === 'string') return field || undefined
  if (field && typeof field === 'object') {
    const obj = field as Record<string, unknown>
    if ('value' in obj && typeof obj.value === 'string') {
      return obj.value || undefined
    }
    if ('display_value' in obj && typeof obj.display_value === 'string') {
      return obj.display_value || undefined
    }
  }
  return undefined
}

/**
 * Maps ServiceNow state codes to human-readable labels for incidents.
 */
function incidentStateLabel(state: string | undefined): string {
  const stateMap: Record<string, string> = {
    '1': 'New',
    '2': 'In Progress',
    '3': 'On Hold',
    '6': 'Resolved',
    '7': 'Closed',
    '8': 'Canceled',
  }
  return state ? stateMap[state] || state : 'Unknown'
}

/**
 * Maps ServiceNow priority codes to human-readable labels.
 */
function priorityLabel(priority: string | undefined): string {
  const priorityMap: Record<string, string> = {
    '1': 'Critical',
    '2': 'High',
    '3': 'Moderate',
    '4': 'Low',
    '5': 'Planning',
  }
  return priority ? priorityMap[priority] || priority : 'Unknown'
}

/**
 * A KB article's body. Wiki-template KB articles populate `wiki` with the body and
 * leave `text` empty; HTML-template articles do the opposite. Falling back to `wiki`
 * keeps both layouts indexable.
 */
function articleBody(article: KBArticle): string {
  return rawValue(article.text) || rawValue(article.wiki) || ''
}

/**
 * Converts a KB article record to an ExternalDocument.
 */
function kbArticleToDocument(article: KBArticle, instanceUrl: string): ExternalDocument {
  const sysId = rawValue(article.sys_id) ?? ''
  const title = rawValue(article.short_description) || rawValue(article.number) || sysId
  const content = htmlToPlainText(articleBody(article))
  const updatedOn = rawValue(article.sys_updated_on) || ''
  const contentHash = `servicenow:${sysId}:${updatedOn}`
  const sourceUrl = `${instanceUrl}/kb_view.do?sys_kb_id=${sysId}`

  return {
    externalId: sysId,
    title,
    content,
    mimeType: 'text/plain',
    sourceUrl,
    contentHash,
    metadata: {
      type: 'kb_article',
      number: rawValue(article.number),
      workflowState: rawValue(article.workflow_state),
      category: displayValue(article.kb_category),
      knowledgeBase: displayValue(article.kb_knowledge_base),
      author: displayValue(article.author) || rawValue(article.sys_created_by),
      lastUpdated: rawValue(article.sys_updated_on),
      createdOn: rawValue(article.sys_created_on),
    },
  }
}

/**
 * Plain text of an incident field, which may hold HTML or plain text. Plain text
 * keeps its lines and `<john@acme.com>` spans, which {@link htmlToPlainText}
 * would flatten and delete, but its character references are still decoded.
 */
function incidentText(value: string): string {
  return looksLikeHtml(value) ? htmlToPlainText(value) : decodeHtmlEntities(value)
}

/**
 * Converts an incident record to an ExternalDocument.
 */
function incidentToDocument(incident: Incident, instanceUrl: string): ExternalDocument {
  const sysId = rawValue(incident.sys_id) ?? ''
  const number = rawValue(incident.number)
  const shortDesc = rawValue(incident.short_description)
  const title = number ? `${number}: ${shortDesc || 'Untitled'}` : shortDesc || sysId

  const parts: string[] = []
  if (shortDesc) {
    parts.push(`Summary: ${shortDesc}`)
  }
  const description = rawValue(incident.description)
  if (description) {
    parts.push(`Description: ${incidentText(description)}`)
  }
  const state = rawValue(incident.state)
  const priority = rawValue(incident.priority)
  parts.push(`State: ${incidentStateLabel(state)}`)
  parts.push(`Priority: ${priorityLabel(priority)}`)
  const category = rawValue(incident.category)
  if (category) {
    parts.push(`Category: ${category}`)
  }
  if (displayValue(incident.assigned_to)) {
    parts.push(`Assigned To: ${displayValue(incident.assigned_to)}`)
  }
  if (displayValue(incident.opened_by)) {
    parts.push(`Opened By: ${displayValue(incident.opened_by)}`)
  }
  const resolutionNotes = rawValue(incident.resolution_notes)
  if (resolutionNotes) {
    parts.push(`Resolution Notes: ${incidentText(resolutionNotes)}`)
  }
  const closeNotes = rawValue(incident.close_notes)
  if (closeNotes) {
    parts.push(`Close Notes: ${incidentText(closeNotes)}`)
  }

  const content = parts.join('\n')
  const updatedOn = rawValue(incident.sys_updated_on) || ''
  const contentHash = `servicenow:${sysId}:${updatedOn}`
  const sourceUrl = `${instanceUrl}/incident.do?sys_id=${sysId}`

  return {
    externalId: sysId,
    title,
    content,
    mimeType: 'text/plain',
    sourceUrl,
    contentHash,
    metadata: {
      type: 'incident',
      number,
      state: incidentStateLabel(state),
      priority: priorityLabel(priority),
      category,
      assignedTo: displayValue(incident.assigned_to),
      openedBy: displayValue(incident.opened_by),
      author: displayValue(incident.opened_by) || rawValue(incident.sys_created_by),
      lastUpdated: rawValue(incident.sys_updated_on),
      createdOn: rawValue(incident.sys_created_on),
    },
  }
}

/**
 * Builds the sysparm_query filter string for KB articles.
 */
function buildKBQuery(sourceConfig: Record<string, unknown>): string {
  const parts: string[] = []

  const workflowState = sourceConfig.workflowState as string | undefined
  if (workflowState && workflowState !== 'all') {
    if (VALID_WORKFLOW_STATES.has(workflowState)) {
      parts.push(`workflow_state=${workflowState}`)
    } else {
      logger.warn('Skipping workflowState filter: value is not in the allowed set', {
        workflowState,
      })
    }
  }

  const kbCategory = sourceConfig.kbCategory as string | undefined
  const trimmedCategory = kbCategory?.trim()
  if (trimmedCategory) {
    if (!KB_CATEGORY_DISALLOWED.test(trimmedCategory)) {
      parts.push(`kb_category.label=${trimmedCategory}`)
    } else {
      logger.warn('Skipping kbCategory filter: value contains disallowed characters', {
        kbCategory: trimmedCategory,
      })
    }
  }

  parts.push(NEWEST_FIRST)
  return parts.join('^')
}

/**
 * Builds the sysparm_query filter string for incidents.
 */
function buildIncidentQuery(sourceConfig: Record<string, unknown>): string {
  const parts: string[] = []

  const incidentState = sourceConfig.incidentState as string | undefined
  if (incidentState && incidentState !== 'all') {
    if (NUMERIC_ID_PATTERN.test(incidentState)) {
      parts.push(`state=${incidentState}`)
    } else {
      logger.warn('Skipping incidentState filter: value is not a numeric ID', { incidentState })
    }
  }

  const incidentPriority = sourceConfig.incidentPriority as string | undefined
  if (incidentPriority && incidentPriority !== 'all') {
    if (NUMERIC_ID_PATTERN.test(incidentPriority)) {
      parts.push(`priority=${incidentPriority}`)
    } else {
      logger.warn('Skipping incidentPriority filter: value is not a numeric ID', {
        incidentPriority,
      })
    }
  }

  parts.push(NEWEST_FIRST)
  return parts.join('^')
}

export const servicenowConnector: ConnectorConfig = {
  ...servicenowConnectorMeta,

  listDocuments: async (
    accessToken: string,
    sourceConfig: Record<string, unknown>,
    cursor?: string,
    syncContext?: Record<string, unknown>
  ): Promise<ExternalDocumentList> => {
    const instanceUrl = resolveServiceNowInstanceUrl(sourceConfig.instanceUrl as string)
    const contentType = (sourceConfig.contentType as string) || 'kb_knowledge'
    const maxItems = resolveMaxItems(sourceConfig.maxItems)
    const authHeader = buildAuthHeader(accessToken, sourceConfig)

    const offset = cursor ? Number(cursor) : 0
    const evidence = readListingEvidence(syncContext)
    const remaining = maxItems - offset
    if (remaining <= 0) {
      /**
       * The `maxItems` cap stopped this listing before the table was exhausted,
       * so it does not represent the full source set. Flagging it keeps the sync
       * engine's deletion reconciliation from reading the missing tail as
       * "deleted at the source" and hard-deleting those documents.
       */
      if (syncContext) syncContext.listingCapped = true
      return { documents: [], hasMore: false }
    }

    const limit = Math.min(PAGE_SIZE, remaining)
    const isKB = contentType === 'kb_knowledge'
    const tableName = isKB ? 'kb_knowledge' : 'incident'
    const query = isKB ? buildKBQuery(sourceConfig) : buildIncidentQuery(sourceConfig)
    const includeImages =
      isKB && isImageExtractionEnabled(servicenowConnectorMeta.imageExtraction, sourceConfig)

    /** Only the main page reads `X-Total-Count`; the probe and rereads skip the instance's COUNT. */
    const fetchWindow = (
      windowOffset: number,
      windowLimit: number,
      { probe = false, count = false }: { probe?: boolean; count?: boolean } = {}
    ) =>
      serviceNowApiGet(
        instanceUrl,
        tableName,
        authHeader,
        {
          sysparm_limit: String(windowLimit),
          sysparm_offset: String(windowOffset),
          sysparm_query: query,
          sysparm_fields: probe ? 'sys_id' : isKB ? KB_FIELDS : INCIDENT_FIELDS,
          sysparm_display_value: 'all',
          sysparm_exclude_reference_link: 'true',
          ...(count ? {} : { sysparm_no_count: 'true' }),
        },
        { maxBytes: probe ? END_PROBE_MAX_BYTES : undefined }
      )

    const toItems = (records: Record<string, unknown>[]): ListedRecord[] => {
      const items: ListedRecord[] = []
      for (const record of records) {
        if (!isServiceNowRecord(record)) {
          logger.warn('Skipping ServiceNow record without sys_id', { table: tableName })
          continue
        }

        /**
         * Retired articles are dropped here, not via the encoded query, so records
         * with no `workflow_state` are never lost to ServiceNow's
         * negative-operator semantics. Paging stays derived from the API result,
         * never from the post-filter document count, so filtering never shifts
         * the offset window.
         */
        if (isKB && !shouldIngestKBArticle(record, sourceConfig.workflowState)) {
          continue
        }

        items.push(
          isKB
            ? { document: kbArticleToDocument(record, instanceUrl), html: articleBody(record) }
            : { document: incidentToDocument(record, instanceUrl), html: '' }
        )
      }
      return items
    }

    /** An item without text is no document of its own, but the images it shows still are. */
    const toPage = async (
      items: ListedRecord[]
    ): Promise<Pick<ExternalDocumentList, 'documents' | 'listingFailures'>> => {
      const documents = items.map((item) => item.document).filter((doc) => doc.content.trim())
      if (!includeImages) return { documents }
      const images = await listArticleImages({ instanceUrl, authHeader }, items, syncContext)
      return { ...images, documents: [...documents, ...images.documents] }
    }

    logger.info('Fetching ServiceNow records', { table: tableName, offset, limit, query })

    const { result, totalCount } = await fetchWindow(offset, limit, { count: true })
    const items = toItems(result)
    const end = offset + limit
    const newestUpdate = evidence?.newestUpdate ?? (result[0] && rawUpdatedOn(result[0]))

    /**
     * Absence deletes documents, so a listing that may have missed a record
     * must not count as proof of it. Records leaving the result set move later
     * ones back over the page boundary unread, which a falling total reveals.
     */
    const mayHaveMissed =
      offset > 0 && (!evidence || totalCount === undefined || totalCount < evidence.total)

    /**
     * ServiceNow applies `sysparm_limit` before ACL evaluation, so a page in the
     * middle of the table can be short, or empty, when the user cannot read some
     * rows. The end is past both the last full page and the total, and has nothing
     * readable after it: ServiceNow does not say whether the total counts rows
     * the user cannot read.
     */
    const atCap = end >= maxItems
    const hasMore =
      (totalCount !== undefined && end < totalCount) ||
      (result.length >= limit && !atCap) ||
      (await fetchWindow(end, END_PROBE_ROWS, { probe: true })).result.length > 0

    if (hasMore && atCap) {
      /**
       * Records exist past the `maxItems` cap. See the `remaining <= 0` branch
       * above: the listing is knowingly incomplete, so reconciliation must not
       * treat the untraversed tail as removed at the source.
       */
      if (syncContext) syncContext.listingCapped = true
      return { ...(await toPage(items)), hasMore: false }
    }

    if (hasMore) {
      const nextCursor = String(end)
      const page = await toPage(items)
      logger.info('Fetched ServiceNow documents', { count: page.documents.length, nextCursor })
      return {
        ...page,
        nextCursor,
        hasMore,
        reconciliationSafe: !mayHaveMissed && !page.listingFailures,
        listingState: {
          /** Without a total, the next page has no evidence that nothing was missed. */
          total: mayHaveMissed ? undefined : totalCount,
          newestUpdate,
          imageFailures: page.listingFailures,
        },
      }
    }

    /**
     * Newest first, a record saved before its page was reached jumps ahead of
     * the pages already read. Past the first page, rereading from the top down to
     * where the listing started picks up every such record. A record saved in
     * the same second as `newestUpdate` can land anywhere among the rows sharing
     * it, so the reread ends only on a strictly older row, or once it has reread
     * every row the listing covered and none was saved after that second.
     */
    const byId = new Map(items.map((item) => [item.document.externalId, item]))
    const canReread = newestUpdate !== undefined && !mayHaveMissed
    let reachedStart = offset === 0
    let sawNewer = false
    let from = 0
    let rereadRecords = 0
    while (canReread && !reachedStart && from < end && rereadRecords < MAX_REREAD_RECORDS) {
      const reread = (await fetchWindow(from, PAGE_SIZE)).result
      from += PAGE_SIZE
      rereadRecords += reread.length
      const saved: Record<string, unknown>[] = []
      for (const record of reread) {
        const updatedOn = rawUpdatedOn(record)
        if (updatedOn === undefined || updatedOn >= newestUpdate) saved.push(record)
        if (updatedOn !== undefined && updatedOn > newestUpdate) sawNewer = true
        if (updatedOn !== undefined && updatedOn < newestUpdate) reachedStart = true
      }
      for (const item of toItems(saved)) byId.set(item.document.externalId, item)
    }
    if (canReread && !reachedStart && from >= end && !sawNewer) reachedStart = true

    const listingConfirmed = !mayHaveMissed && reachedStart
    if (!listingConfirmed) {
      logger.warn('ServiceNow listing could not be confirmed complete', {
        table: tableName,
        offset,
        totalCount,
        reachedStart,
      })
    }
    const page = await toPage([...byId.values()])
    logger.info('Fetched ServiceNow documents', { count: page.documents.length })

    return {
      ...page,
      hasMore: false,
      reconciliationSafe: listingConfirmed && !page.listingFailures,
    }
  },

  /**
   * Fetches one record by sys_id, or one image with the details of its article.
   *
   * No `workflow_state` guard is applied here on purpose. The sync engine calls
   * this only to hydrate content for documents that `listDocuments` already
   * admitted (and only for `contentDeferred` entries, which here are images),
   * so a second filter could only turn an already-selected document into a skip.
   */
  getDocument: async (
    accessToken: string,
    sourceConfig: Record<string, unknown>,
    externalId: string
  ): Promise<ExternalDocument | null> => {
    const contentType = (sourceConfig.contentType as string) || 'kb_knowledge'
    const authHeader = buildAuthHeader(accessToken, sourceConfig)
    const isKB = contentType === 'kb_knowledge'
    const tableName = isKB ? 'kb_knowledge' : 'incident'
    const image = isKB ? parseArticleImageId(externalId) : null
    const recordId = image?.articleId ?? externalId

    if (!SYS_ID_PATTERN.test(recordId)) {
      logger.warn('Rejecting ServiceNow getDocument with invalid sys_id', {
        externalId,
        table: tableName,
      })
      return null
    }

    const instanceUrl = resolveServiceNowInstanceUrl(sourceConfig.instanceUrl as string)

    /**
     * `serviceNowApiGetById` resolves `null` only for a 404 (or an empty result);
     * every other failure throws, so the sync engine records a visible failed
     * document instead of dropping the record with no counter and no error log.
     */
    const record = await serviceNowApiGetById(instanceUrl, tableName, recordId, authHeader, {
      sysparm_fields: image ? KB_DETAIL_FIELDS : isKB ? KB_FIELDS : INCIDENT_FIELDS,
      sysparm_display_value: 'all',
      sysparm_exclude_reference_link: 'true',
    })

    if (!record || !isServiceNowRecord(record)) {
      return null
    }

    const doc = isKB
      ? kbArticleToDocument(record, instanceUrl)
      : incidentToDocument(record, instanceUrl)

    if (image) return getArticleImage({ instanceUrl, authHeader }, doc, image.attachmentId)
    return doc.content.trim() ? doc : null
  },

  matchContentHash: matchArticleImageHash,

  validateConfig: async (
    accessToken: string,
    sourceConfig: Record<string, unknown>
  ): Promise<{ valid: boolean; error?: string }> => {
    const instanceUrl = sourceConfig.instanceUrl as string | undefined
    const username = sourceConfig.username as string | undefined
    const contentType = sourceConfig.contentType as string | undefined
    const maxItems = sourceConfig.maxItems as string | undefined

    if (!instanceUrl?.trim()) {
      return { valid: false, error: 'Instance URL is required' }
    }

    if (!username?.trim()) {
      return { valid: false, error: 'Username is required' }
    }

    if (!contentType) {
      return { valid: false, error: 'Content type is required' }
    }

    if (maxItems && (Number.isNaN(Number(maxItems)) || Number(maxItems) <= 0)) {
      return { valid: false, error: 'Max items must be a positive number' }
    }

    const tableName = contentType === 'kb_knowledge' ? 'kb_knowledge' : 'incident'

    /**
     * `resolveServiceNowInstanceUrl` and `buildAuthHeader` both reject malformed
     * config by throwing, so they run inside the same try as the probe — outside
     * it, a rejected instance URL or a colon-bearing username would escape
     * `validateConfig` as an exception instead of a readable validation error.
     */
    try {
      const normalizedUrl = resolveServiceNowInstanceUrl(instanceUrl)
      const authHeader = buildAuthHeader(accessToken, sourceConfig)

      await serviceNowApiGet(
        normalizedUrl,
        tableName,
        authHeader,
        {
          sysparm_limit: '1',
          sysparm_offset: '0',
          sysparm_fields: 'sys_id',
        },
        { retryOptions: VALIDATE_RETRY_OPTIONS }
      )
      return { valid: true }
    } catch (error) {
      return { valid: false, error: toError(error).message || 'Failed to connect to ServiceNow' }
    }
  },

  mapTags: (metadata: Record<string, unknown>): Record<string, unknown> => {
    const result: Record<string, unknown> = {}

    if (typeof metadata.type === 'string') {
      result.type = metadata.type === 'kb_article' ? 'KB Article' : 'Incident'
    }

    const state = metadata.state ?? metadata.workflowState
    if (typeof state === 'string') {
      result.state = state
    }

    if (typeof metadata.priority === 'string') {
      result.priority = metadata.priority
    }

    if (typeof metadata.category === 'string') {
      result.category = metadata.category
    }

    const author = metadata.author
    if (typeof author === 'string') {
      result.author = author
    }

    const lastUpdated = parseServiceNowDate(metadata.lastUpdated)
    if (lastUpdated) {
      result.lastUpdated = lastUpdated
    }

    return result
  },
}
