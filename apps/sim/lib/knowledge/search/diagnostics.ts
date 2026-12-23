import { AsyncLocalStorage } from 'node:async_hooks'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type {
  GitLabSearchKind,
  LiveSearchProvider,
  NativeSearchQuery,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { nativeDateBounds } from '@/lib/knowledge/search/date-bounds'

const logger = createLogger('KnowledgeSearchDiagnostics', { logLevel: 'INFO' })
const PROGRESS_INTERVAL_MS = 5000

type RetrievalLeg = 'vector' | 'keyword' | 'tags'
export type SearchStage =
  | 'document_read'
  | 'document_read.sql'
  | 'tool_input'
  | 'tool_application'
  | 'tool_presentation'
  | 'workspace_application'
  | 'organization_application'
  | 'knowledge_application'
  | 'scope_resolution'
  | 'knowledge_context'
  | 'availability'
  | 'billing_attribution'
  | 'usage_admission'
  | 'tag_filters'
  | 'input_provenance'
  | 'embedding'
  | 'access_scope'
  | 'defaults'
  | 'retrieval'
  | 'live_source_grants'
  | 'permitted_documents'
  | 'result_provenance'
  | 'reranking'
  | 'usage_recording'
  | 'overage_billing'
  | 'tag_definitions'
  | 'metadata_provenance'
  | RetrievalLeg
  | `${RetrievalLeg}.candidates`
  | `${RetrievalLeg}.hydration`
  | `${RetrievalLeg}.connection_acquire`
  | `${RetrievalLeg}.sql`
  | 'vector.settings'
  | 'vector.probe'
  | 'vector.page'
  | 'vector.exact_candidates'
  | 'vector.exact'
  | 'vector.candidate_search'
  | 'access_batch.connectors'
  | 'access_batch.live_proof'
  | 'live.policies'
  | 'live.accounts'
  | 'live.resolve'
  | 'live.session'
  | 'live.search'
  | 'live.verify'
  | 'live.preview'
  | 'live.read'

/** Fixed, content-free fields. Never pass queries, filters, document identities, SQL, or errors. */
export interface SearchDiagnosticMetadata {
  operation?: 'search_workspace' | 'read_document'
  surface?: 'dashboard' | 'mcp' | 'copilot' | 'workflow' | 'api' | 'slack' | 'other'
  toolCallId?: string
  executionId?: string
  organizationId?: string
  workspaceId?: string
  workflowId?: string
  scopeKind?: 'workspace' | 'organization'
  accessScopeKind?: 'workspace' | 'user'
  principalKind?: string
  topK?: number
  knowledgeBaseCount?: number
  documentFilterCount?: number
  hasSourceFilter?: boolean
  hasDateFilter?: boolean
  /** Whether a live search was limited to the caller (`me`) or another person; never the email. */
  involving?: 'me' | 'person'
  tagFilterCount?: number
  hasProvenance?: boolean
  searchMode?: 'hybrid' | 'vector'
  boostRecency?: boolean
  embeddingDimensions?: number
  vectorRanking?: 'exact' | 'exact-candidates' | 'projection-walk'
  /**
   * Whether the bounded traversal filled its candidate limit. `underfilled` means visibility
   * removed enough neighbours that the rerank pool is smaller than requested, which lowers recall
   * without widening the scan. Not an assertion about the physical index PostgreSQL selected.
   */
  vectorCandidateScan?: 'planned' | 'underfilled'
  vectorBudgetMs?: number
  vectorCandidateLimit?: number
  /** Visible documents the tractability probe enumerated, capped at its own document limit. */
  vectorProbeDocumentCount?: number
  vectorCandidateCount?: number
  vectorCandidateDimensions?: number
  resultCount?: number
  /** Tool output before the executor's final egress projection; counts only, never content. */
  toolResultBytes?: number
  passageBytes?: number
  originalPassageBytes?: number
  retrievalStatus?: 'complete' | 'partial'
  /** Why a live search reached no account; its summary's outcome is then `nothing_searched`. */
  retrievalReason?: 'no_connected_sources'
  timedOutLegs?: RetrievalLeg[]
  maxPassageBytes?: number
  uniqueDocumentCount?: number
  /**
   * Access predicates yielded to the caller. The first needs no query and no live proof; every
   * later one costs a connector discovery query plus a live source proof over the network.
   */
  accessBatchCount?: number
  /** Connector identities sent for live proof, summed over every batch after the first. */
  liveProofConnectorCount?: number
  accountCount?: number
  searchedAccountCount?: number
  nativeQueryCount?: number
  /** Words in the plain query; the words themselves are never logged. */
  queryTermCount?: number
  /** Words across the native queries' text, which `queryTermCount` does not count. */
  nativeQueryTermCount?: number
  sortBy?: WorkspaceSearchFilters['sortBy']
  /** Days between a date filter's bounds, when it has both. */
  dateWindowDays?: number
  /** One entry per native query, in request order, so `queryIndex` resolves to a provider. */
  nativeQueries?: NativeQueryShape[]
  /** Whether a read named its document by a pasted source link rather than a document ID. */
  fromLink?: boolean
  /** The source a read came from; a search reports its sources on each provider summary. */
  provider?: LiveSearchProvider
  /** The provider's type for the document read, such as `message` or `file`. */
  documentKind?: string
  /** Characters in the whole document text a read found, not just the window it returned. */
  contentCharacters?: number
  returnedCharacters?: number
  /** Whether a read continued from an earlier window rather than starting at the beginning. */
  continued?: boolean
  hasMore?: boolean
}

/** What a native query asked for, without its text, modifiers, cursor, or account. */
interface NativeQueryShape {
  provider: LiveSearchProvider
  kind?: NativeSearchQuery['kind']
  browse?: NativeSearchQuery['browse']
  hasText: boolean
  hasModifiers: boolean
  hasCursor: boolean
  hasProject: boolean
  targetsAccount: boolean
  keywordOnly: boolean
  termClauseCount: number
}

const DAY_MS = 86_400_000

/** The content-free shape of a search request: counts, flags, and the enums it selected. */
export function describeSearchRequest(input: {
  query: string
  filters?: WorkspaceSearchFilters
  nativeQueries?: readonly NativeSearchQuery[]
  involving?: string
}): SearchDiagnosticMetadata {
  const { start, end } = nativeDateBounds({ filters: input.filters })
  const termCount = (text = '') => text.split(/\s+/).filter(Boolean).length
  return {
    queryTermCount: termCount(input.query),
    sortBy: input.filters?.sortBy,
    ...(input.involving ? { involving: input.involving === 'me' ? 'me' : 'person' } : {}),
    ...(start && end
      ? { dateWindowDays: Math.round(((Date.parse(end) - Date.parse(start)) / DAY_MS) * 10) / 10 }
      : {}),
    ...(input.nativeQueries?.length
      ? {
          nativeQueryTermCount: input.nativeQueries.reduce(
            (count, query) => count + termCount(query.query),
            0
          ),
          nativeQueries: input.nativeQueries.map((query) => ({
            provider: query.provider,
            kind: query.kind,
            browse: query.browse,
            hasText: Boolean(query.query),
            hasModifiers: Boolean(query.modifiers?.trim()),
            hasCursor: Boolean(query.cursor),
            hasProject: Boolean(query.project),
            targetsAccount: Boolean(query.accountId),
            keywordOnly: Boolean(query.keywordOnly),
            termClauseCount: query.termClauses?.length ?? 0,
          })),
        }
      : {}),
  }
}

/** Lowercase type names such as `message` or `merge_requests`, as provider adapters define them. */
const DOCUMENT_KIND = /^[a-z][a-z0-9_]{0,31}$/
/** A registered MIME type, which Drive reports as a file's kind. */
const MIME_TYPE = /^(application|audio|font|image|model|text|video)\/[a-z0-9][a-z0-9.+-]{0,79}$/

/**
 * A provider's document type when it is a type name or MIME type. A kind passed through from a
 * provider in any other form, which could carry free text, becomes `other`.
 */
export function documentKindLabel(kind: string | undefined): string | undefined {
  if (!kind) return undefined
  return DOCUMENT_KIND.test(kind) || MIME_TYPE.test(kind) ? kind : 'other'
}

interface StageTiming {
  count: number
  totalMs: number
  maxMs: number
  errors: number
}

interface SearchTrace {
  searchId: string
  startedAt: number
  metadata: SearchDiagnosticMetadata
  stages: Partial<Record<SearchStage, StageTiming>>
  /** The first failure thrown through the trace, kept even when an outer caller swallows it. */
  failure?: ReturnType<typeof describeFailure>
  active: Map<
    symbol,
    { stage: SearchStage; startedAt: number; provider?: LiveSearchProvider; accountIndex?: number }
  >
}

const traces = new AsyncLocalStorage<SearchTrace>()
const scopes = new AsyncLocalStorage<SearchDiagnosticMetadata>()
const providers = new AsyncLocalStorage<ProviderTrace>()
const currentStages = new AsyncLocalStorage<SearchStage>()
const currentQueries = new AsyncLocalStorage<number | undefined>()
const roundMs = (value: number) => Math.round(value * 100) / 100

const MAX_PROVIDER_REQUEST_DIAGNOSTICS = 128

/**
 * Events a provider adapter reports while it searches, counted on its provider summary. Each is
 * a fixed code; an adapter never passes provider data through one.
 */
type SearchProviderSignal =
  /** Channels a Slack search with text listed alongside its messages. */
  | 'slack.channels_listed'
  /** An empty search filtered to a channel the account can see. */
  | 'slack.channel_filter_exists'
  /** An empty search filtered to a channel the lookup did not return or the account cannot see. */
  | 'slack.channel_filter_missing'
  /** The channel lookup had another page and no exact match, so it ruled nothing out. */
  | 'slack.channel_filter_unresolved'
  /** The channel lookup failed; the search kept its results without a note. */
  | 'slack.channel_lookup_failed'
  /** A Slack file read returned the preview instead of the file's text. */
  | 'slack.file_preview'
  /** The collection a GitLab search named, or `default` for the source's usual collections. */
  | `gitlab.kind.${GitLabSearchKind | 'default'}`
  /** A GitLab search named one project. */
  | 'gitlab.project_scoped'
  /** A GitLab project named by URL or in another case was matched to the one project it names. */
  | 'gitlab.project_normalized'
  /** Rows GitLab returned for the query as written, before Sim's permission checks. Group searches only. */
  | 'gitlab.rows_returned'
  /** Of those, rows in projects the viewer is granted, through a group that still matches. Group searches only. */
  | 'gitlab.rows_granted'
  /** Of those, rows the viewer may see: no confidential or source-filtered issues. Group searches only. */
  | 'gitlab.rows_visible'
  /** Rows a GitLab session's page returned, before the search verifies them. */
  | 'gitlab.rows_page'
  /** Group sources a combined GitLab search covered. */
  | 'gitlab.combined_members'
  /** A GitLab search named a project no searched group holds or the viewer is not granted. */
  | 'gitlab.skipped_project_not_covered'
  /** A GitLab search named a collection the source does not serve. */
  | 'gitlab.skipped_kind_not_served'
  /** Groups a GitLab page left out: moved, not imported, or not checkable. */
  | 'gitlab.groups_left_out'
  /** GitLab searched an empty page again for any of the query's words. */
  | 'gitlab.any_term_ran'
  /** Rows GitLab returned for any of the words, before Sim's permission checks. */
  | 'gitlab.any_term_rows_returned'
  /** Of those, rows in projects the viewer is granted, through a group that still matches. */
  | 'gitlab.any_term_rows_granted'
  /** Results holding some of the words that the page gained. */
  | 'gitlab.any_term_matches'
  /** An empty page could have been searched for any of the words, but the caller allows no second look. */
  | 'gitlab.any_term_not_allowed'
  /** Too little of the account's deadline was left to search for any of the words. */
  | 'gitlab.any_term_skipped_no_time'

const FAILURE_REASONS = [
  'outbound_admission',
  'provider_validation',
  'provider_access_denied',
  /** The file's owner or admin restricts downloading it; reconnecting will not help. */
  'provider_policy',
  /** The connected account reaches no site or workspace the provider can search. */
  'no_accessible_site',
  'provider_rate_limited',
  'provider_http_error',
  'request_budget_exceeded',
  'mcp_tool_unavailable',
  'mcp_schema_incompatible',
  'mcp_tool_error',
  'mcp_payload_too_large',
  'mcp_payload_unreadable',
  'mcp_account_required',
  /** A read failed in a way the same read may get past if retried, such as a timeout. */
  'provider_retryable',
  /** A read failed in a way retrying the same read will not change. */
  'provider_error',
  /** The account never got to search: no slot freed with enough of the search deadline left. */
  'not_started',
] as const
export type SearchFailureReason = (typeof FAILURE_REASONS)[number]

const ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_ABORTED',
  'ABORT_ERR',
  'ERR_STREAM_PREMATURE_CLOSE',
  'MANAGED_CREDENTIAL_NOT_FOUND',
  'MANAGED_CREDENTIAL_UNAVAILABLE',
  'MANAGED_CREDENTIAL_PROVIDER_MISMATCH',
  'MANAGED_CREDENTIAL_REVOKED',
  'MANAGED_CREDENTIAL_NEEDS_REAUTH',
  'MANAGED_CREDENTIAL_INSUFFICIENT_SCOPE',
  'MANAGED_CREDENTIAL_INVALID_TOKEN_SET',
  'MANAGED_CREDENTIAL_CONFIGURATION_UNAVAILABLE',
  'MANAGED_CREDENTIAL_IDENTITY_UNAVAILABLE',
  'MANAGED_CREDENTIAL_REFRESH_FAILED',
  'CONFIGURATION_UNAVAILABLE',
  'INVALID_CONFIGURATION',
  'MISSING_SCOPE',
  'ROUTE_BLOCKED',
  'UNSUPPORTED_TRANSPORT',
  'GATEWAY_UNAVAILABLE',
  'GATEWAY_CERTIFICATE_INVALID',
])

interface ProviderMetadata {
  provider: LiveSearchProvider
  /** The account's position among those a search fanned out to; a read has one account. */
  accountIndex?: number
}

interface ProviderResult {
  queryIndex?: number
  status: 'ok' | 'partial' | 'reconnect' | 'rate_limited' | 'unavailable' | 'timeout'
  resultCount: number
  coverage?: {
    unverified: boolean
    verificationRateLimited: boolean
    servicePartial: boolean
    providerPartial: boolean
    undatedExcluded: boolean
    undatedUnsorted: boolean
    moreUnsorted: boolean
    emptyContinuable: boolean
  }
}

interface RequestMetadata {
  transport: 'native_http' | 'mcp'
  method?: 'GET' | 'POST'
  /** Only code-allowlisted tool names; never remote descriptions or arguments. */
  tool?: string
}

interface RequestOutcome {
  httpStatus?: number
  /** Provider reason codes already filtered through the provider's fixed allowlist. */
  providerReasons?: string[]
}

interface RequestDiagnostic extends RequestMetadata, RequestOutcome {
  stage?: SearchStage
  queryIndex?: number
  startedAfterMs: number
  elapsedMs?: number
  outcome?: 'success' | 'error'
  failure?: ReturnType<typeof describeFailure>
}

interface ProviderTrace {
  searchId: string
  closed: boolean
  pendingRequestCount: number
  metadata: ProviderMetadata
  startedAt: number
  stages: Partial<Record<SearchStage, StageTiming>>
  results: Array<ProviderResult & { failure?: ReturnType<typeof describeFailure> }>
  requests: RequestDiagnostic[]
  requestCount: number
  failedRequestCount: number
  signals: Partial<Record<SearchProviderSignal, number>>
  responseShapes: ProviderResponseShape[]
}

const MAX_RESPONSE_SHAPES = 4
const MAX_SHAPE_KEYS = 30
const SHAPE_KEY = /^[a-z][a-z_]{0,47}$/

/**
 * Key names of one provider search response, never its values. Temporary diagnostic, removed once
 * Zoom's undocumented `search_meetings` shape is known (SIM-2003).
 */
interface ProviderResponseShape {
  queryIndex?: number
  envelopeKeys: string[]
  rowCount: number
  rowKeys: string[]
  /** Keys not logged: not lowercase words, past the cap, or (rows) in fewer than half the rows. */
  droppedKeyCount: number
  /** Row keys that held an `https://` string: `true` when none of those strings had `pwd=`. */
  linkKeys: Record<string, boolean>
  /** Whether any row had each category the caller expects. */
  knownCategories: Record<string, boolean>
  /** Rows whose category is none of the expected ones. */
  otherCategoryCount: number
}

/** Loggable keys seen at least `minCount` times, and how many distinct keys were dropped. */
function shapeKeys(keys: string[], minCount: number): { kept: string[]; dropped: number } {
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  const kept = [...counts]
    .filter(([key, count]) => SHAPE_KEY.test(key) && count >= minCount)
    .map(([key]) => key)
    .sort(compareStrings)
    .slice(0, MAX_SHAPE_KEYS)
  return { kept, dropped: counts.size - kept.length }
}

/**
 * Failure classes recognized by error name, on the error or its cause, when no diagnostic code or
 * domain class applies. `ResponseAborted` is the reason Next.js gives a request's signal when its
 * caller disconnects; `AbortError` is a cancellation of Sim's own.
 */
const NAMED_FAILURES: Record<string, string> = {
  AbortError: 'aborted',
  OutboundRoutingError: 'outbound_routing',
  PayloadSizeLimitError: 'response_size_limit',
  ResponseAborted: 'cancelled',
  SyntaxError: 'invalid_json',
  TimeoutError: 'timeout',
}

const namedFailure = (name: unknown) =>
  typeof name === 'string' && Object.hasOwn(NAMED_FAILURES, name) ? NAMED_FAILURES[name] : undefined

/**
 * The MCP SDK rejects a request it timed out with RequestTimeout (-32001) and the timeout in
 * `data`, and a request cancelled through its signal with the same code and the abort reason's
 * text (`<name>: <message>`) after this prefix.
 */
const MCP_CANCELLED = /^MCP error -32001: (\w+)/

function mcpRequestTimeoutReason(record: Record<string, unknown>): string | undefined {
  if (record.name !== 'McpError' || record.code !== -32001) return undefined
  if (typeof toRecord(record.data).timeout === 'number') return 'timeout'
  const cancelled = MCP_CANCELLED.exec(typeof record.message === 'string' ? record.message : '')
  return namedFailure(cancelled?.[1])
}

/** Codes the HTTP clients give a request that outlasted its own timeout. */
const TIMEOUT_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
])

function failureReason(error: unknown, record: Record<string, unknown>): string {
  /** A provider timeout keeps an explicit code such as `not_started`, but not the default one. */
  if (record.status === 'timeout' && record.diagnosticCode === 'provider_validation')
    return 'timeout'
  const coded = FAILURE_REASONS.find((candidate) => candidate === record.diagnosticCode)
  if (coded) return coded
  if (error instanceof OrchestrationError) return error.code
  return (
    namedFailure(record.name) ??
    mcpRequestTimeoutReason(record) ??
    namedFailure(toRecord(record.cause).name) ??
    ([record.code, toRecord(record.cause).code].some(
      (code) => typeof code === 'string' && TIMEOUT_CODES.has(code)
    )
      ? 'timeout'
      : 'unexpected_error')
  )
}

/** A refusal's static code, such as `group_moved`; anything else is left out. */
const refusalCode = (value: unknown) =>
  typeof value === 'string' && /^[a-z]+(?:_[a-z]+){0,5}$/.test(value) ? value : undefined

/** Error messages, stacks, response bodies, and arbitrary provider codes never enter logs. */
function describeFailure(error: unknown) {
  const record = toRecord(error)
  const code = (value: unknown) =>
    typeof value === 'string' && ERROR_CODES.has(value)
      ? value
      : typeof value === 'number' &&
          [-32700, -32600, -32601, -32602, -32603, -32000, -32001].includes(value)
        ? value
        : undefined
  const reason = failureReason(error, record)
  const httpStatus =
    typeof record.httpStatus === 'number' &&
    Number.isInteger(record.httpStatus) &&
    record.httpStatus >= 100 &&
    record.httpStatus <= 599
      ? record.httpStatus
      : undefined
  const errorCode = code(record.code)
  const causeCode = code(toRecord(record.cause).code)
  const refusal = refusalCode(record.refusal)
  const retryAfterSeconds =
    typeof record.retryAfterSeconds === 'number' &&
    Number.isFinite(record.retryAfterSeconds) &&
    record.retryAfterSeconds > 0
      ? Math.ceil(record.retryAfterSeconds)
      : undefined
  return {
    reason,
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    ...(errorCode === undefined ? {} : { code: errorCode }),
    ...(causeCode === undefined ? {} : { causeCode }),
    ...(refusal === undefined ? {} : { refusal }),
  }
}

/** A provider keeps its own waterfall while sharing the request's search ID and stage totals. */
export async function withSearchProviderDiagnostics<T>(
  metadata: ProviderMetadata,
  run: () => Promise<T>
): Promise<T> {
  const root = traces.getStore()
  if (!root) return run()
  const provider: ProviderTrace = {
    searchId: root.searchId,
    closed: false,
    pendingRequestCount: 0,
    metadata,
    startedAt: performance.now(),
    stages: {},
    results: [],
    requests: [],
    requestCount: 0,
    failedRequestCount: 0,
    signals: {},
    responseShapes: [],
  }
  return providers.run(provider, async () => {
    let failure: ReturnType<typeof describeFailure> | undefined
    try {
      return await run()
    } catch (error) {
      failure = describeFailure(error)
      throw error
    } finally {
      provider.closed = true
      logger.info('Live search provider completed', {
        searchId: root.searchId,
        operation: root.metadata.operation,
        ...metadata,
        startedAfterMs: roundMs(provider.startedAt - root.startedAt),
        elapsedMs: roundMs(performance.now() - provider.startedAt),
        outcome: failure
          ? 'error'
          : provider.results.some((result) => result.status !== 'ok')
            ? 'partial'
            : 'success',
        ...(failure ? { failure } : {}),
        stages: provider.stages,
        results: provider.results,
        requests: structuredClone(provider.requests),
        requestCount: provider.requestCount,
        failedRequestCount: provider.failedRequestCount,
        pendingRequestCount: provider.pendingRequestCount,
        omittedRequestCount: provider.requestCount - provider.requests.length,
        ...(Object.keys(provider.signals).length ? { signals: provider.signals } : {}),
        ...(provider.responseShapes.length ? { responseShapes: provider.responseShapes } : {}),
      })
    }
  })
}

/** Captures query-level failures even when the application returns other providers' results. */
export function recordSearchProviderResult(result: ProviderResult, error?: unknown): void {
  providers.getStore()?.results.push({
    ...result,
    ...(error === undefined ? {} : { failure: describeFailure(error) }),
  })
}

/** Counts a provider adapter's event on the summary of the provider it runs under. */
export function recordSearchProviderSignal(signal: SearchProviderSignal, count = 1): void {
  const provider = providers.getStore()
  if (provider) provider.signals[signal] = (provider.signals[signal] ?? 0) + count
}

/**
 * Records the key names of a search response and its rows, once per call, on the provider summary.
 * Values never leave this function: only lowercase key names, whether a key held a password-free
 * `https://` link, and which of `knownCategories` appeared under `categoryKey`. Temporary (SIM-2003).
 */
export function recordSearchProviderResponseShape(
  envelope: Record<string, unknown>,
  rows: readonly unknown[],
  categoryKey: string,
  knownCategories: readonly string[]
): void {
  const provider = providers.getStore()
  if (!provider || provider.responseShapes.length >= MAX_RESPONSE_SHAPES) return
  const records = rows.slice(0, 300).filter(isRecordLike)
  const envelopeKeys = shapeKeys(Object.keys(envelope), 1)
  const rowKeys = shapeKeys(
    records.flatMap((row) => Object.keys(row)),
    records.length / 2
  )
  const linkKeys: Record<string, boolean> = {}
  for (const row of records)
    for (const key of rowKeys.kept) {
      const value = row[key]
      if (typeof value === 'string' && value.startsWith('https://'))
        linkKeys[key] = (linkKeys[key] ?? true) && !value.includes('pwd=')
    }
  const categories = records.map((row) => row[categoryKey])
  const queryIndex = currentQueries.getStore()
  provider.responseShapes.push({
    ...(queryIndex === undefined ? {} : { queryIndex }),
    envelopeKeys: envelopeKeys.kept,
    rowCount: rows.length,
    rowKeys: rowKeys.kept,
    droppedKeyCount: envelopeKeys.dropped + rowKeys.dropped,
    linkKeys,
    knownCategories: Object.fromEntries(
      knownCategories.map((known) => [known, categories.includes(known)])
    ),
    otherCategoryCount: categories.filter(
      (category) => typeof category !== 'string' || !knownCategories.includes(category)
    ).length,
  })
}

/** Native query ordinals distinguish parallel requests without retaining their query text. */
export function withSearchQueryDiagnostics<T>(
  queryIndex: number | undefined,
  run: () => Promise<T>
): Promise<T> {
  return currentQueries.run(queryIndex, run)
}

/** Bounded request records retain failures swallowed by fallbacks and verification filters. */
export async function withSearchRequestDiagnostics<T>(
  metadata: RequestMetadata,
  run: (record: (outcome: RequestOutcome) => void) => Promise<T>
): Promise<T> {
  const provider = providers.getStore()
  if (!provider) return run(() => undefined)
  const startedAt = performance.now()
  const diagnostic: RequestDiagnostic = {
    ...metadata,
    stage: currentStages.getStore(),
    queryIndex: currentQueries.getStore(),
    startedAfterMs: roundMs(startedAt - provider.startedAt),
  }
  provider.requestCount++
  const requestIndex = provider.requestCount - 1
  provider.pendingRequestCount++
  const retained = provider.requests.length < MAX_PROVIDER_REQUEST_DIAGNOSTICS
  if (retained) provider.requests.push(diagnostic)
  try {
    const result = await run((outcome) => Object.assign(diagnostic, outcome))
    diagnostic.outcome = 'success'
    return result
  } catch (error) {
    provider.failedRequestCount++
    diagnostic.outcome = 'error'
    diagnostic.failure = describeFailure(error)
    throw error
  } finally {
    diagnostic.elapsedMs = roundMs(performance.now() - startedAt)
    provider.pendingRequestCount--
    if (provider.closed && retained) {
      logger.info('Live search request completed after provider', {
        searchId: provider.searchId,
        ...provider.metadata,
        requestIndex,
        ...diagnostic,
      })
    }
  }
}

export function annotateSearchDiagnostics(metadata: SearchDiagnosticMetadata): void {
  const trace = traces.getStore()
  if (trace) Object.assign(trace.metadata, metadata)
}

export function recordSearchStageDuration(stage: SearchStage, milliseconds: number): void {
  const trace = traces.getStore()
  if (!trace) return
  const timing = (trace.stages[stage] ??= { count: 0, totalMs: 0, maxMs: 0, errors: 0 })
  timing.count++
  timing.totalMs = roundMs(timing.totalMs + milliseconds)
  timing.maxMs = roundMs(Math.max(timing.maxMs, milliseconds))
  const provider = providers.getStore()
  if (provider) {
    const local = (provider.stages[stage] ??= { count: 0, totalMs: 0, maxMs: 0, errors: 0 })
    local.count++
    local.totalMs = roundMs(local.totalMs + milliseconds)
    local.maxMs = roundMs(Math.max(local.maxMs, milliseconds))
  }
}

/** Timings include waiting on the dependency; nested and parallel stages must not be summed. */
export async function measureSearchStage<T>(
  stage: SearchStage,
  run: () => T | PromiseLike<T>
): Promise<T> {
  const trace = traces.getStore()
  if (!trace) return run()
  const span = Symbol(stage)
  const startedAt = performance.now()
  trace.active.set(span, { stage, startedAt, ...providers.getStore()?.metadata })
  try {
    return await currentStages.run(stage, run)
  } catch (error) {
    const timing = (trace.stages[stage] ??= { count: 0, totalMs: 0, maxMs: 0, errors: 0 })
    timing.errors++
    const provider = providers.getStore()
    if (provider) {
      const local = (provider.stages[stage] ??= { count: 0, totalMs: 0, maxMs: 0, errors: 0 })
      local.errors++
    }
    throw error
  } finally {
    trace.active.delete(span)
    recordSearchStageDuration(stage, performance.now() - startedAt)
  }
}

/**
 * Metadata every search trace started inside `run` carries, such as the IDs of the workflow run a
 * tool call serves, without starting a trace of its own.
 */
export function withSearchDiagnosticScope<T>(
  metadata: SearchDiagnosticMetadata,
  run: () => Promise<T>
): Promise<T> {
  return scopes.run(metadata, run)
}

/** One correlated summary per invocation, plus active stages every five seconds while stalled. */
export async function withSearchDiagnostics<T>(
  metadata: SearchDiagnosticMetadata,
  run: () => Promise<T>
): Promise<T> {
  const outer = traces.getStore()
  if (outer) {
    annotateSearchDiagnostics(metadata)
    try {
      return await run()
    } catch (error) {
      outer.failure ??= describeFailure(error)
      throw error
    }
  }
  const trace: SearchTrace = {
    searchId: generateId(),
    startedAt: performance.now(),
    metadata: { ...scopes.getStore(), ...metadata },
    stages: {},
    active: new Map(),
  }
  return traces.run(trace, async () => {
    const snapshot = () => ({
      searchId: trace.searchId,
      ...trace.metadata,
      elapsedMs: roundMs(performance.now() - trace.startedAt),
      stages: structuredClone(trace.stages),
      activeStages: [...trace.active.values()].map(({ startedAt, ...active }) => ({
        ...active,
        elapsedMs: roundMs(performance.now() - startedAt),
      })),
    })
    const timer = setInterval(() => {
      logger.info('Knowledge search still running', snapshot())
    }, PROGRESS_INTERVAL_MS)
    timer.unref()
    let outcome = 'error'
    try {
      const result = await run()
      outcome =
        result && typeof result === 'object' && 'success' in result && result.success === false
          ? 'error'
          : trace.metadata.retrievalReason
            ? 'nothing_searched'
            : trace.metadata.retrievalStatus === 'partial'
              ? 'partial'
              : 'success'
      return result
    } catch (error) {
      trace.failure ??= describeFailure(error)
      throw error
    } finally {
      clearInterval(timer)
      logger.info('Knowledge search completed', {
        ...snapshot(),
        outcome,
        ...(trace.failure ? { failure: trace.failure } : {}),
      })
    }
  })
}
