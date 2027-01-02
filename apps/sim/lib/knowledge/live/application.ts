import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { safeCompare } from '@sim/security/compare'
import { hmacSha256Hex } from '@sim/security/hmac'
import { canonicalJson } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { z } from 'zod'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { liveSearchInvolvingSchema } from '@/lib/api/contracts/knowledge/search'
import type {
  WorkspaceKnowledgeSearchData,
  WorkspaceKnowledgeSearchResult,
} from '@/lib/api/contracts/mothership-assistant-tools'
import {
  type LiveSearchAccountStatus,
  type LiveSearchProvider,
  type LiveSourceStatus,
  nativeSearchQueriesSchema,
  type NativeSearchQuery,
  workspaceSearchFiltersSchema,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { fingerprint, instantScopePart } from '@/lib/api/cursor-binding'
import { admitContent } from '@/lib/core/application'
import { env } from '@/lib/core/config/env'
import { inheritFailureMarks } from '@/lib/core/errors/failure-log'
import { isRetryableNetworkError } from '@/lib/core/errors/retryable-infrastructure'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type ResourceOwner,
  resourceScopeFromOwner,
  resourceScopeKey,
} from '@/lib/core/resource-scope'
import { createPinnedConnectionPool } from '@/lib/core/security/input-validation.server'
import { createConcurrencyLimit, waitWithAbort } from '@/lib/core/utils/concurrency'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { MANAGED_MCP_CONNECTORS } from '@/lib/credential-groups/managed-mcp-connectors'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeOwnerContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import type { SearchKnowledgeInput } from '@/lib/knowledge/application/search'
import {
  instrumentReadUseCase,
  instrumentSearchUseCase,
} from '@/lib/knowledge/application/search-diagnostics'
import { connectorDisplayName } from '@/lib/knowledge/connectors/search-connectors'
import {
  type LiveAccountSession,
  openLiveAccountSession,
} from '@/lib/knowledge/live/account-session'
import {
  listLiveAccounts,
  loadSearchApprovals,
  type ResolvedLiveAccount,
  resolveListedLiveAccount,
  resolveLiveAccount,
} from '@/lib/knowledge/live/accounts'
import {
  candidateFor,
  compareAccounts,
  type LiveCandidate,
  safeContent,
  verifyCandidates,
} from '@/lib/knowledge/live/candidates'
import {
  dateSortDirection,
  hasDateBounds,
  matchesSourceDates,
  sourceDate,
  sourceDateType,
  withImpliedListingBound,
} from '@/lib/knowledge/live/dates'
import {
  availableFirstParty,
  type FirstPartyAsker,
  readFirstParty,
  searchFirstParty,
} from '@/lib/knowledge/live/first-party'
import { adminGitLabAccountsHolding } from '@/lib/knowledge/live/gitlab-admin'
import { NativeRefusal, NativeSearchError } from '@/lib/knowledge/live/http'
import { integrationOutcomes } from '@/lib/knowledge/live/integration-outcomes'
import { type DocumentLink, LINKABLE_SOURCES, parseDocumentLinks } from '@/lib/knowledge/live/links'
import { isManagedSearchMcpProvider } from '@/lib/knowledge/live/managed-mcp-config'
import { joinMessages } from '@/lib/knowledge/live/pages'
import { loadLiveSearchPolicies } from '@/lib/knowledge/live/policy-store'
import { isSearchProviderEnabled } from '@/lib/knowledge/live/provider-rollout'
import {
  filtersByPerson,
  hasModifiedDate,
  liveSearchGuidance,
  searchesWithoutTerms,
} from '@/lib/knowledge/live/providers'
import { LiveReadError } from '@/lib/knowledge/live/read-error'
import {
  type LiveAccount,
  type LiveContributor,
  matchesAccountId,
  type NativeDocument,
} from '@/lib/knowledge/live/types'
import {
  annotateSearchDiagnostics,
  describeSearchRequest,
  documentKindLabel,
  measureSearchStage,
  recordSearchProviderResult,
  withSearchProviderDiagnostics,
  withSearchQueryDiagnostics,
} from '@/lib/knowledge/search/diagnostics'
import {
  FIRST_PARTY_SEARCH_SOURCES,
  isFirstPartySearchSource,
} from '@/lib/knowledge/search/first-party-catalog'
import {
  LIVE_SEARCH_PROVIDER_CATALOG,
  LIVE_SEARCH_PROVIDER_IDS,
  supportsLiveSearchMode,
} from '@/lib/knowledge/search/live-provider-catalog'
import {
  encodeFirstPartyReference,
  encodeLiveReference,
  includesLiveDocument,
  isFirstPartyReference,
  liveDocumentKey,
  liveReferenceOwner,
  readFirstPartyReference,
  readLiveReference,
} from '@/lib/knowledge/search/live-reference'
import { encodedWindowEnd, READ_WINDOW_CHARACTERS } from '@/lib/knowledge/search/read-window'
import { RRF_K } from '@/lib/knowledge/search/recency'
import { matchPassage } from '@/lib/knowledge/search/snippet'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'
import { queryRelevance } from '@/lib/knowledge/search/text-match'
import { organizationRoutes } from '@/lib/navigation/paths'
import {
  type MemberActivitySurface,
  recordSearchActivity,
} from '@/lib/organizations/member-activity/record'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const boundContinuationSchema = z
  .object({
    v: z.literal(2),
    scope: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    cursor: z.string().min(1).max(2048),
    listingEndDate: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
type BoundContinuation = z.output<typeof boundContinuationSchema>
const signedContinuationSchema = boundContinuationSchema.extend({
  signature: z.string().regex(/^[a-f0-9]{64}$/),
})

type BoundProvider = 'hubspot' | 'zoom' | 'lucid' | 'notion'

function hasBoundContinuation(provider: string): provider is BoundProvider {
  return ['hubspot', 'zoom', 'lucid', 'notion'].includes(provider)
}

function continuationSignature(provider: BoundProvider, value: BoundContinuation): string {
  return hmacSha256Hex(
    `live-search-continuation:${provider}:${canonicalJson(value)}`,
    env.BETTER_AUTH_SECRET
  )
}

function readBoundContinuation(provider: BoundProvider, value: string): BoundContinuation {
  try {
    const prefix = `${provider}:`
    if (!value.startsWith(prefix) || value.length > (provider === 'hubspot' ? 512 : 4000))
      throw new Error('Invalid continuation')
    const { signature, ...continuation } = signedContinuationSchema.parse(
      JSON.parse(Buffer.from(value.slice(prefix.length), 'base64url').toString('utf8'))
    )
    if (!safeCompare(signature, continuationSignature(provider, continuation)))
      throw new Error('Invalid continuation signature')
    if (provider === 'hubspot' && !/^[1-9]\d{0,3}$/.test(continuation.cursor))
      throw new Error('Invalid HubSpot continuation')
    return continuation
  } catch {
    throw new NativeRefusal(
      'invalid_cursor',
      `Invalid ${provider} cursor. Restart this search without a cursor.`
    )
  }
}

function writeBoundContinuation(provider: BoundProvider, value: BoundContinuation): string {
  const payload = boundContinuationSchema.parse(value)
  const signed = { ...payload, signature: continuationSignature(provider, payload) }
  const cursor = `${provider}:${Buffer.from(JSON.stringify(signed)).toString('base64url')}`
  if (cursor.length > (provider === 'hubspot' ? 512 : 4000))
    throw new NativeSearchError(
      'unavailable',
      'The provider continuation is too large. Narrow the query and restart without a cursor.'
    )
  return cursor
}

interface LiveSearchOptions {
  surface?: SearchKnowledgeInput['surface']
  /**
   * Server-only: the person's use this search is part of, set by the adapter that knows it (the
   * Search page, a Search MCP call, a chat or Slack turn); see `recordSearchActivity` for what it
   * counts. Unset, as for workflows and scheduled tasks, the search counts nothing.
   */
  activitySurface?: MemberActivitySurface | undefined
  query: string
  topK: number
  filters?: WorkspaceSearchFilters
  nativeQueries?: NativeSearchQuery[]
  /** Only items this person took part in: `me` or another person's lowercase email. */
  involving?: string
  signal?: AbortSignal
  resultSecretRegistry?: ResolvedSecretTraceRegistry
  /**
   * Server-only: receives each account's verified, filter-matching items with the people they
   * name, before the cross-account merge cuts them to `topK`. Expert ranking reads these.
   */
  onContributions?: ((items: LiveContributionItem[]) => void) | undefined
  /**
   * Server-only: the caller ranks each account's own results, so the merge's note that more
   * matches ranked below the returned ones would be wrong advice and is left out.
   */
  rankedByAccount?: true | undefined
  /**
   * Admits the provider searches a call is about to make, one per account, before it makes them;
   * a surface with a per-call budget rejects by throwing.
   */
  admitReads?: ((accounts: number) => Promise<void>) | undefined
}

/** One verified item of a live search, with the people its source names on it. */
export interface LiveContributionItem {
  provider: string
  /** 1-based position within its account's results. */
  rank: number
  result: WorkspaceKnowledgeSearchResult
  contributors: LiveContributor[]
}
export type LiveSearchInput = ResourceOwner & LiveSearchOptions

/**
 * A live search's result. `retrieval.reason` is `no_connected_sources` when no account was
 * searched because the caller has none connected here, with `connectUrl` where they connect one.
 */
export type LiveKnowledgeSearchData = WorkspaceKnowledgeSearchData & {
  retrieval: { reason?: 'no_connected_sources'; connectUrl?: string }
}

export function matchesLiveFilters(
  document: NativeDocument,
  documentId: string,
  provider: string,
  filters?: WorkspaceSearchFilters
): boolean {
  if (!matchesSourceDates(document, provider, filters)) return false
  if (filters?.source && filters.source !== provider) return false
  if (filters?.documentIds && !includesLiveDocument(filters.documentIds, documentId)) return false
  if (filters?.modifiedAfter || filters?.modifiedBefore) {
    const modified = Date.parse(document.modifiedAt ?? '')
    if (!Number.isFinite(modified)) return false
    if (
      filters.modifiedAfter &&
      (!Number.isFinite(Date.parse(filters.modifiedAfter)) ||
        modified < Date.parse(filters.modifiedAfter))
    )
      return false
    if (
      filters.modifiedBefore &&
      (!Number.isFinite(Date.parse(filters.modifiedBefore)) ||
        modified > Date.parse(filters.modifiedBefore))
    )
      return false
  }
  return true
}
function resultFor(
  { document, documentId }: LiveCandidate,
  account: { provider: string; displayName: string },
  rank: number,
  previewQuery: string,
  registry?: ResolvedSecretTraceRegistry
): WorkspaceKnowledgeSearchResult {
  return {
    documentId,
    knowledgeBaseId: '',
    knowledgeBaseName: account.displayName,
    documentName: safeContent(document.title, registry),
    sourceUrl: isKnowledgeSourceUrl(document.url) ? document.url : null,
    ...(document.containerName
      ? { sourceContainerName: safeContent(document.containerName, registry) }
      : {}),
    ...(document.containerUrl && isKnowledgeSourceUrl(document.containerUrl)
      ? { sourceContainerUrl: document.containerUrl }
      : {}),
    connectorType: account.provider,
    sourceModifiedAt:
      document.modifiedAt && Number.isFinite(Date.parse(document.modifiedAt))
        ? new Date(document.modifiedAt).toISOString()
        : null,
    sourceDate: sourceDate(document, account.provider) ?? null,
    sourceDateType: sourceDateType(account.provider, document),
    author: document.author ? safeContent(document.author, registry) : null,
    content: matchPassage(safeContent(document.content, registry), previewQuery, PREVIEW_CHARACTERS)
      .content,
    chunkIndex: 0,
    similarity: 1 / (RRF_K + rank),
  }
}

/**
 * Accounts resolving their credential and opening their session at once. That phase reads the
 * database (credentials, source settings, provider rollout) along with the network calls those
 * reads lead to, such as a token refresh or a Google Directory lookup and delegated token mints,
 * so it is bounded well under the web database pool. The bound is per account, not per
 * connection: Google delegation resolves its subjects concurrently, and concurrent subjects share
 * one service-account key read. Provider searches are not bounded: a search waits
 * for every account, and a second wave would add a full provider round trip.
 */
const ACCOUNT_OPEN_CONCURRENCY = 6
/** Milliseconds a whole search may take. */
const SEARCH_DEADLINE_MS = 20_000
/** Milliseconds one account may take once it gets a slot, within what remains of the search. */
const ACCOUNT_DEADLINE_MS = 12_000
/** An account reaching its turn with less than this left before its deadline is not searched. */
const ACCOUNT_START_FLOOR_MS = 1500
const MAX_ACCOUNTS = 20

/** Account status when a merge cut results that its cursor would skip. */
export const LIVE_MORE_RANKED_BELOW_MESSAGE =
  'More matches ranked below the returned results. Search this account alone to see them.'
/** Account status on a date-sorted search whose order this account's later pages may change. */
export const LIVE_DATE_ORDER_MESSAGE =
  'Date order covers retrieved results; follow continuation before claiming an overall earliest or latest match.'
/** Account status when the search deadline arrives before the account gets its turn. */
export const LIVE_NOT_STARTED_MESSAGE =
  'Not searched before the search deadline. Search this account alone or narrow the query.'
/** Account status for each eligible account beyond {@link MAX_ACCOUNTS}. */
export const LIVE_OVER_ACCOUNT_LIMIT_MESSAGE = `Not searched: one search covers at most ${MAX_ACCOUNTS} accounts. Search this source or account alone.`
/** Account status when a search filtered by person reaches a provider that cannot apply it. */
export const LIVE_NO_PERSON_FILTER_MESSAGE =
  'Not searched: this source cannot filter by this person. Search it without involving.'
/** Account status when an updated-date filter reaches a source whose items carry no updated date. */
const LIVE_NO_MODIFIED_DATE_MESSAGE =
  "No matches: this source's items have no updated date, so updated-date filters match none of them."
/** Account status when a search without terms reaches a source that searches only by terms. */
const LIVE_NO_TERMS_MESSAGE = 'Not searched: this source needs search terms.'
/** Previews center on the query's longest matching term, like indexed passages. */
const PREVIEW_CHARACTERS = 1800
/**
 * Characters a scaled read returns for one document. Two documents at this size, with about a
 * thousand characters of metadata each, stay under the 50,000-character size at which MCP clients
 * such as Claude Code save a tool result to a file rather than show it; a call of more documents
 * shares that budget, as the MCP server's batched read sizes it.
 */
const SCALED_READ_DOCUMENT_CHARACTERS = 20_000

/**
 * Where one read's window ends: the standard page, or for a caller that scales its window, up to
 * {@link SCALED_READ_DOCUMENT_CHARACTERS} as the result encodes it. A live document is one chunk,
 * so its window is sized by characters, not by the chunk limit. The window is never shorter than
 * the standard page.
 */
function readWindowEnd(content: string, start: number, scaledWindow: boolean | undefined): number {
  const standardEnd = Math.min(content.length, start + READ_WINDOW_CHARACTERS)
  return scaledWindow
    ? encodedWindowEnd(content, start, SCALED_READ_DOCUMENT_CHARACTERS, standardEnd)
    : standardEnd
}

/** Top results per account read for a passage when their provider returns only an excerpt. */
const PREVIEW_READS = 3
/** A slow preview read keeps the provider's excerpt rather than delaying the search. */
const PREVIEW_DEADLINE_MS = 2500
/** Text kept around the match from a preview read, so a long document stays bounded. */
const PREVIEW_SOURCE_CHARACTERS = 100_000

/**
 * Replaces the excerpt or metadata of an account's top results with their full text, so their
 * preview is a passage around the match like other providers' results rather than a prompt to
 * read. A result is read only once verification permits it and it is among the top results the
 * denials so far leave, so reads overlap the verification of other results without reading one
 * that is denied. A session whose verification spends the budget reads draw on reads only after
 * verification, so a preview never costs a result its check. `attach` gives text only to the verified results it is passed and cancels every
 * other read. A read that fails or misses its deadline keeps the provider's preview.
 */
function streamPreviewReads(
  session: LiveAccountSession,
  candidates: LiveCandidate[],
  matchingOf: (verified: LiveCandidate[]) => LiveCandidate[],
  query: string
) {
  const reads = new Map<string, { text: Promise<string | undefined>; abandoned: AbortController }>()
  const permitted = new Set<string>()
  const rejected = new Set<string>()
  const read = (candidate: LiveCandidate) => {
    const started = reads.get(candidate.documentId)
    if (started) return started.text
    const abandoned = new AbortController()
    const signal = AbortSignal.any([abandoned.signal, AbortSignal.timeout(PREVIEW_DEADLINE_MS)])
    const text = waitWithAbort(session.previewText(candidate.document, signal), signal).catch(
      () => undefined
    )
    reads.set(candidate.documentId, { text, abandoned })
    return text
  }
  return {
    verified(candidate: LiveCandidate, allowed: boolean) {
      ;(allowed ? permitted : rejected).add(candidate.documentId)
      const remaining = candidates.filter(({ documentId }) => !rejected.has(documentId))
      for (const leading of matchingOf(remaining).slice(0, PREVIEW_READS))
        if (permitted.has(leading.documentId)) read(leading)
    },
    async attach(verified: LiveCandidate[]): Promise<LiveCandidate[]> {
      const leading = verified.slice(0, PREVIEW_READS)
      const kept = new Set(leading.map(({ documentId }) => documentId))
      for (const [documentId, { abandoned }] of reads) if (!kept.has(documentId)) abandoned.abort()
      const texts = await Promise.all(leading.map(read))
      return verified.map((candidate, index) => {
        const text = texts[index]?.trim()
        if (!text) return candidate
        const content = matchPassage(text, query, PREVIEW_SOURCE_CHARACTERS).content
        return { ...candidate, document: { ...candidate.document, content } }
      })
    },
    cancel() {
      for (const { abandoned } of reads.values()) abandoned.abort()
    },
  }
}

/** Whether a contributor is the provider user the member's own connection signs in as; logins ignore case. */
function isConnectedUser(providerUserId: string | undefined, selfUserId: string | undefined) {
  return Boolean(
    providerUserId && selfUserId && providerUserId.toLowerCase() === selfUserId.toLowerCase()
  )
}

/** Keeps the first of candidates a provider marked as the same item, such as a shared meeting. */
function firstOfEachDocument(candidates: LiveCandidate[]): LiveCandidate[] {
  const seen = new Set<string>()
  return candidates.filter(({ document }) => {
    if (!document.dedupeKey) return true
    if (seen.has(document.dedupeKey)) return false
    seen.add(document.dedupeKey)
    return true
  })
}

/** Whether a result lacks the date metadata the requested date filters need. */
function lacksFilterDate(
  document: NativeDocument,
  provider: string,
  filters?: WorkspaceSearchFilters
): boolean {
  return (
    (Boolean(filters?.startDate || filters?.endDate) && !sourceDate(document, provider)) ||
    (Boolean(filters?.modifiedAfter || filters?.modifiedBefore) &&
      !Number.isFinite(Date.parse(document.modifiedAt ?? '')))
  )
}

/** HTTP statuses with which providers refuse a page cursor they did not issue or no longer honor. */
const CURSOR_REFUSAL_STATUSES = new Set([400, 404, 410, 422])

/** What a refused continuation tells the caller to do. */
const LIVE_CURSOR_REFUSED_MESSAGE =
  'The provider rejected this cursor; it is invalid or has expired. Run the query again without the cursor to start from the first page.'

/** One native query paired with its index in the request, or neither for a plain-query search. */
interface NativeTarget {
  native?: NativeSearchQuery
  queryIndex?: number
}

function targetsAccount(query: NativeSearchQuery, account: LiveAccount): boolean {
  return (
    query.provider === account.provider &&
    (!query.accountId || matchesAccountId(account, query.accountId))
  )
}

/** The page where the caller connects their own accounts in this scope. */
function liveIntegrationsUrl(owner: ResourceOwner): string {
  const path = owner.organizationId
    ? organizationRoutes(owner.organizationId).integrations
    : `/workspace/${owner.workspaceId}/integrations`
  return new URL(path, getBaseUrl()).href
}

/**
 * Approved sources the caller has no account for, as `not_connected` statuses with where to
 * connect each, limited to `source` when set and to the providers `include` accepts.
 */
export function notConnectedSources(
  {
    approvals,
    connected,
    organizationId,
    source,
  }: {
    approvals: ReadonlyMap<string, boolean>
    connected: readonly { provider: string }[]
    organizationId: string
    source?: string | undefined
  },
  include: (provider: LiveSearchProvider) => boolean = () => true
): LiveSourceStatus[] {
  return LIVE_SEARCH_PROVIDER_IDS.filter(
    (provider) =>
      (!source || provider === source) &&
      include(provider) &&
      approvals.get(provider) === true &&
      !connected.some((account) => account.provider === provider)
  ).map((provider): LiveSourceStatus => ({
    source: provider,
    status: 'not_connected',
    message: `Connect your ${provider} account to include it.`,
    connect: connectHint(provider, { organizationId }),
  }))
}

/** `partial` when any source was cut short, needs reconnecting, or failed. */
export function liveCoverage(statuses: readonly Pick<LiveSourceStatus, 'status'>[]) {
  return statuses.some(
    ({ status }) => status === 'partial' || status === 'reconnect' || status === 'failed'
  )
    ? ('partial' as const)
    : ('complete' as const)
}

/** The connection a source's status asks the caller to make: its provider and where to connect it. */
export function connectHint(provider: LiveSearchProvider, owner: ResourceOwner) {
  return {
    providerId: LIVE_SEARCH_PROVIDER_CATALOG[provider].credentialProviderIds[0] ?? provider,
    url: liveIntegrationsUrl(owner),
  }
}

/**
 * Why a plain search that reached no account returned nothing, and where the caller connects one;
 * an empty result would otherwise read as a search that found nothing.
 */
function nothingSearchedGuidance(
  owner: ResourceOwner,
  source: string | undefined,
  hasOtherAccounts: boolean,
  searchedFirstParty: boolean
): string {
  if (source && isFirstPartySearchSource(source))
    return `Nothing was searched: ${FIRST_PARTY_SEARCH_SOURCES[source].title} cannot be searched here.`
  const connect = liveIntegrationsUrl(owner)
  return source && hasOtherAccounts
    ? `Nothing was searched: you have no connected ${source} account here. Connect one at ${connect}, or search without the source filter.`
    : `${searchedFirstParty ? 'Only Sim itself' : 'Nothing'} was searched: you have no connected sources here. Connect your accounts at ${connect}, then search again.`
}

type UnreachedStatus = Pick<LiveSearchAccountStatus, 'status' | 'message'>

/**
 * Why a native query reached no account. Only a source the caller can connect themselves is a
 * `reconnect`, the status that carries where to connect it. Never rejects: it words a status, and
 * must not fail the search.
 */
async function unreachedQueryStatus(
  { provider, accountId }: NativeSearchQuery,
  owner: ResourceOwner,
  source: string | undefined,
  connected: readonly LiveAccount[],
  /** Null when no organization decides. */
  approvals: Promise<ReadonlyMap<string, boolean> | null>
): Promise<UnreachedStatus> {
  const unavailable = (message: string): UnreachedStatus => ({ status: 'unavailable', message })
  if (source && source !== provider) return unavailable(`The source filter leaves ${provider} out.`)
  /** Its accounts were all tried, so one that is connected can only have failed on the ID. */
  if (accountId && connected.some((account) => account.provider === provider))
    return unavailable(
      `No connected ${provider} account has this account ID. Omit accountId to search every ${provider} account.`
    )
  try {
    const [approved, enabled] = await Promise.all([
      approvals,
      isSearchProviderEnabled(provider, resourceScopeFromOwner(owner)),
    ])
    if (!enabled) return unavailable(`${provider} is not available for Search here.`)
    if (approved && approved.get(provider) !== true)
      return unavailable(
        `This organization has not approved ${provider} for Search. An organization admin can approve it.`
      )
  } catch {
    return unavailable(`Not searched: no ${provider} account could be found for you. Try again.`)
  }
  if (!supportsLiveSearchMode(provider, 'member'))
    return unavailable(
      `Admins manage the ${provider} connection, and no ${provider} source is open to you. Ask an admin for access.`
    )
  return {
    status: 'reconnect',
    message: `Not searched: you have not connected your ${provider} account. Connect it, then search again.`,
  }
}

const liveKnowledgeSearch = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.search,
  resolveContext: ({ input }: { input: LiveSearchInput }) => resolveKnowledgeOwnerContext(input),
  async execute({ principal, input, seatClass }): Promise<LiveKnowledgeSearchData> {
    /** Live provider results carry no stored provenance; they are projected through `safeContent`. */
    await admitContent(principal, [])
    // actorless-unsupported: live search uses the person's own connected accounts; a workflow run reaches it only as its person, and one without is refused before it gets an organization principal.
    const userId = requirePrincipalSubjectUserId(principal)
    if (input.organizationId) await requireOrganizationSearchAvailable(input.organizationId)
    input.signal?.throwIfAborted()
    const owner = liveReferenceOwner(userId, resourceScopeKey(resourceScopeFromOwner(input)))
    const queries = input.nativeQueries
      ? nativeSearchQueriesSchema.parse(input.nativeQueries)
      : undefined
    const requestedFilters = input.filters
      ? workspaceSearchFiltersSchema.parse(input.filters)
      : undefined
    input = {
      ...input,
      filters: requestedFilters,
      involving: liveSearchInvolvingSchema.optional().parse(input.involving),
    }
    if (
      (!input.query.trim() && !queries?.some((query) => query.query)) ||
      queries?.some((query) => !query.query)
    )
      input = { ...input, filters: withImpliedListingBound(input.filters, new Date()) }
    annotateSearchDiagnostics(
      describeSearchRequest({
        query: input.query,
        filters: input.filters,
        nativeQueries: queries,
        involving: input.involving,
      })
    )
    if (
      (!input.query.trim() &&
        !hasDateBounds(input.filters) &&
        !queries?.some((query) => query.query || query.browse)) ||
      (!queries && input.filters?.source === 'lucid' && !input.query.trim()) ||
      input.query.length > 2000 ||
      !Number.isInteger(input.topK) ||
      input.topK < 1 ||
      input.topK > 50
    )
      throw new OrchestrationError('validation', 'Invalid live search query or result limit')
    const filters = input.filters
    if (
      filters?.startDate &&
      filters.endDate &&
      Date.parse(filters.startDate) >= Date.parse(filters.endDate)
    )
      throw new OrchestrationError('validation', 'endDate must be after startDate')
    if (queries?.some((query) => !query.query && !query.browse) && !hasDateBounds(filters))
      throw new OrchestrationError('validation', 'Empty native queries require a date bound')
    const searchDeadline = Date.now() + SEARCH_DEADLINE_MS
    const searchSignal = input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(SEARCH_DEADLINE_MS)])
      : AbortSignal.timeout(SEARCH_DEADLINE_MS)
    /** An account's native queries with their request index; none searches it with the plain query. */
    const nativesFor = (account: LiveAccount): NativeTarget[] =>
      queries
        ? [...queries.entries()]
            .filter(([, query]) => targetsAccount(query, account))
            .map(([queryIndex, native]) => ({ native, queryIndex }))
        : [{}]
    /** Native queries and expert rankings are about connected accounts, so neither reads Sim's own. */
    const firstPartySearch =
      queries || input.onContributions
        ? undefined
        : searchFirstParty(
            { principal, owner: input, seatClass },
            { query: input.query, limit: input.topK, filters, involving: input.involving },
            searchSignal
          )
    /** Awaited with the accounts; a failure before then must not go unhandled. */
    firstPartySearch?.catch(() => {})
    const [policies, allAccounts] = await Promise.all([
      measureSearchStage('live.policies', () => loadLiveSearchPolicies(input)),
      measureSearchStage('live.accounts', () => listLiveAccounts(input, userId)),
    ])
    if (queries) {
      /**
       * Queries naming different sources of one combined account count toward its own limits; the
       * renamed queries only check that limit and are not what is searched.
       */
      const named = queries.map((query) => {
        const { accountId } = query
        const account = accountId
          ? allAccounts.find(
              (listed) =>
                listed.provider === query.provider &&
                listed.id !== accountId &&
                matchesAccountId(listed, accountId)
            )
          : undefined
        return account ? { ...query, accountId: account.id } : query
      })
      const checked = named.some((query, index) => query !== queries[index])
        ? nativeSearchQueriesSchema.safeParse(named)
        : undefined
      if (checked && !checked.success)
        throw new OrchestrationError(
          'validation',
          checked.error.issues[0]?.message ?? 'Invalid native queries'
        )
    }
    const reachable = allAccounts
      .filter(
        (account) =>
          (!filters?.source || filters.source === account.provider) &&
          nativesFor(account).length > 0
      )
      .sort(compareAccounts)
    const unreached = [...(queries ?? []).entries()].filter(
      ([, query]) => !reachable.some((account) => targetsAccount(query, account))
    )
    /** Worded beside the search, so results do not wait for it. */
    const approvals = unreached.length ? loadSearchApprovals(input) : Promise.resolve(null)
    approvals.catch(() => {})
    const unreachedStatuses = Promise.all(
      unreached.map(async ([queryIndex, query]): Promise<LiveSearchAccountStatus> => ({
        accountId: query.accountId ?? '',
        provider: query.provider,
        queryIndex,
        displayName: query.provider,
        ...(await unreachedQueryStatus(query, input, filters?.source, allAccounts, approvals)),
      }))
    )
    /**
     * Updated-date bounds match nothing in a source without updated dates, so a search not aimed
     * at that source skips it; one aimed at it still searches it to say why.
     */
    const undated =
      queries || filters?.source || !(filters?.modifiedAfter || filters?.modifiedBefore)
        ? []
        : reachable.filter((account) => !hasModifiedDate(account.provider))
    /** A search without terms or a target skips sources that refuse one, unless already skipped. */
    const termless =
      queries || filters?.source || input.query.trim()
        ? []
        : reachable.filter(
            (account) => !searchesWithoutTerms(account.provider) && !undated.includes(account)
          )
    const searchable = reachable.filter(
      (account) => !undated.includes(account) && !termless.includes(account)
    )
    /** A person filter skips the sources that cannot apply it rather than return them unfiltered. */
    const eligible = searchable.filter(
      (account) =>
        !input.involving || filtersByPerson(account.provider, input.involving, account.scopes)
    )
    /** A native query's own status says why it reached no account, unless there are none at all. */
    const noAccountSearched = reachable.length === 0 && (!queries || allAccounts.length === 0)
    const selected = eligible.slice(0, MAX_ACCOUNTS)
    await input.admitReads?.(selected.length)
    const openingAccount = createConcurrencyLimit(ACCOUNT_OPEN_CONCURRENCY)
    annotateSearchDiagnostics({
      operation: 'search_workspace',
      accountCount: eligible.length,
      searchedAccountCount: selected.length,
      nativeQueryCount: queries?.length ?? 0,
    })
    const direction = dateSortDirection(filters)
    const dateSorted = Boolean(direction)
    const pool = createPinnedConnectionPool()
    type SearchedQuery = {
      status: LiveSearchAccountStatus
      /** Each result with the key that identifies its item across this call's queries. */
      results: { key: string; result: WorkspaceKnowledgeSearchResult }[]
      /** Why the account searched nothing the query names, its page's out-of-scope message. */
      outOfScope?: string
      /**
       * The source date through which a date-ordered page that continues holds every match: a
       * result shown past it may be outranked by one on a later page.
       */
      orderedThrough?: number
    }
    const searchQuery = async (
      account: LiveAccount,
      resolved: Awaited<ReturnType<typeof resolveListedLiveAccount>>,
      session: Awaited<ReturnType<typeof openLiveAccountSession>>,
      native: NativeSearchQuery | undefined,
      status: Pick<LiveSearchAccountStatus, 'accountId' | 'provider' | 'displayName' | 'queryIndex'>
    ): Promise<SearchedQuery> => {
      let queryFilters = filters
      let queryNative = native
      let continuationScope: string | undefined
      let listingEndDate: string | undefined
      if (hasBoundContinuation(account.provider)) {
        continuationScope = fingerprint(
          canonicalJson({
            provider: account.provider,
            user: userId,
            owner: resourceScopeKey(resourceScopeFromOwner(input)),
            account: account.id,
            query: (native?.query ?? input.query).trim(),
            kind: native?.kind,
            ...(['lucid', 'notion'].includes(account.provider)
              ? { browse: native?.browse, project: native?.project, topK: input.topK }
              : {}),
            sort: requestedFilters?.sortBy ?? 'relevance',
            startDate: instantScopePart(requestedFilters?.startDate),
            endDate: instantScopePart(requestedFilters?.endDate),
            modifiedAfter: instantScopePart(requestedFilters?.modifiedAfter),
            modifiedBefore: instantScopePart(requestedFilters?.modifiedBefore),
            documentIds: requestedFilters?.documentIds
              ? [...new Set(requestedFilters.documentIds.map(liveDocumentKey))].sort(compareStrings)
              : undefined,
          })
        )
        if (native?.cursor) {
          const continuation = readBoundContinuation(account.provider, native.cursor)
          const allowsListingBound =
            Boolean(dateSortDirection(requestedFilters)) && !hasDateBounds(requestedFilters)
          if (
            continuation.scope !== continuationScope ||
            (continuation.listingEndDate && !allowsListingBound) ||
            (allowsListingBound && !native.query && !continuation.listingEndDate)
          )
            throw new NativeRefusal(
              'cursor_stale',
              'The cursor does not match this account, query, kind, or filters. Restart without a cursor.'
            )
          listingEndDate = continuation.listingEndDate
          queryFilters = listingEndDate
            ? { ...requestedFilters, endDate: listingEndDate }
            : requestedFilters
          queryNative = { ...native, cursor: continuation.cursor }
        } else if (!hasDateBounds(requestedFilters)) {
          listingEndDate = filters?.endDate
        }
      }
      const page = await measureSearchStage('live.search', () =>
        session.search({
          filters: queryFilters,
          policy: session.policy,
          query: input.query,
          native: queryNative,
          involving: input.involving,
          limit: input.topK,
          scopes: resolved.account.scopes,
          ...(input.onContributions ? { contributors: true } : {}),
        })
      )
      const candidates = page.documents
        .filter((document) => document.id)
        .map((document) => candidateFor(document, account, owner))
      const matchingOf = (verified: LiveCandidate[]) =>
        firstOfEachDocument(
          verified.filter(({ document, documentId }) =>
            matchesLiveFilters(document, documentId, account.provider, queryFilters)
          )
        )
      /**
       * Local filters run first so provider verification is spent only on eligible results.
       * Undated results are verified too, so their exclusion is reported only when readable.
       */
      const eligible = candidates.filter(
        ({ document, documentId }) =>
          matchesLiveFilters(document, documentId, account.provider, queryFilters) ||
          lacksFilterDate(document, account.provider, queryFilters)
      )
      /**
       * A native query's operators would anchor the passage, so only plain queries preview; an
       * expert search reads no passage, so it skips the previews' document reads.
       */
      const previews =
        !native && !input.onContributions && input.query.trim()
          ? streamPreviewReads(session, eligible, matchingOf, input.query)
          : undefined
      let verification: Awaited<ReturnType<typeof verifyCandidates>>
      let matching: LiveCandidate[]
      let previewed: LiveCandidate[]
      try {
        verification = await measureSearchStage('live.verify', () =>
          verifyCandidates(
            session,
            eligible,
            session.verifySharesPreviewBudget ? undefined : previews?.verified
          )
        )
        matching = matchingOf(verification.permitted)
        previewed = previews
          ? await measureSearchStage('live.preview', () => previews.attach(matching))
          : matching
      } finally {
        previews?.cancel()
      }
      const { permitted, unverified, rateLimited } = verification
      const undatedExcluded = permitted.some(({ document }) =>
        lacksFilterDate(document, account.provider, queryFilters)
      )
      const undatedUnsorted =
        dateSorted && matching.some(({ document }) => !sourceDate(document, account.provider))
      const more = Boolean(page.nextCursor || page.hasMore)
      const orderedThrough =
        dateSorted && more && page.dateOrdered
          ? page.documents
              .map((document) => Date.parse(sourceDate(document, account.provider) ?? ''))
              .filter(Number.isFinite)
              .at(-1)
          : undefined
      const moreUnsorted = dateSorted && more && orderedThrough === undefined
      /**
       * More matches exist that no cursor reaches: a reason to narrow the search, not a gap in
       * coverage, which a provider reports as partial.
       */
      const moreWithoutCursor = Boolean(page.hasMore && !page.nextCursor)
      /** A continuable page with nothing readable proves nothing about the pages after it. */
      const emptyContinuable = Boolean(page.nextCursor && !matching.length)
      const degraded =
        unverified ||
        session.servicePartial ||
        page.partial ||
        undatedExcluded ||
        undatedUnsorted ||
        moreUnsorted ||
        emptyContinuable
      const scored = previewed.map((candidate, index) => ({
        candidate,
        result: resultFor(
          candidate,
          account,
          index + 1,
          native?.query || input.query,
          input.resultSecretRegistry
        ),
      }))
      input.onContributions?.(
        scored.map(({ candidate, result }, index) => ({
          provider: account.provider,
          rank: index + 1,
          result,
          contributors: (candidate.document.contributors ?? []).map((contributor) => ({
            ...contributor,
            ...(isConnectedUser(contributor.providerUserId, page.selfUserId)
              ? { self: true as const }
              : {}),
            ...(contributor.name
              ? { name: safeContent(contributor.name, input.resultSecretRegistry) }
              : {}),
            ...(contributor.email
              ? { email: safeContent(contributor.email, input.resultSecretRegistry) }
              : {}),
          })),
        }))
      )
      const searched: SearchedQuery = {
        ...(page.outOfScope && page.message ? { outOfScope: page.message } : {}),
        ...(orderedThrough !== undefined && !undatedUnsorted ? { orderedThrough } : {}),
        status: {
          ...status,
          status: degraded ? 'partial' : 'ok',
          message: joinMessages([
            page.outOfScope ? undefined : page.message,
            session.servicePartial
              ? 'Service account verification covered a bounded subset of the configured users. Narrow the source user list for complete coverage; external Drive users can only search files also visible to the source administrator.'
              : undefined,
            unverified
              ? rateLimited
                ? 'The provider rate-limited verification, so some results were omitted. Try again later.'
                : 'Some results could not be verified against the source settings and were omitted.'
              : undefined,
            undatedExcluded
              ? 'Some results lacked date metadata and were excluded; date coverage is incomplete.'
              : undefined,
            moreUnsorted || undatedUnsorted ? LIVE_DATE_ORDER_MESSAGE : undefined,
            moreWithoutCursor
              ? 'More matches exist beyond these results. Narrow the query or search one source to see them.'
              : undefined,
            emptyContinuable
              ? 'No readable matches on this page. Continue with nextCursor for more.'
              : undefined,
          ]),
          ...(page.folders
            ? {
                folders: page.folders.map((folder) => ({
                  ...folder,
                  name: safeContent(folder.name, input.resultSecretRegistry),
                })),
              }
            : {}),
          nextCursor:
            page.nextCursor && continuationScope && hasBoundContinuation(account.provider)
              ? writeBoundContinuation(account.provider, {
                  v: 2,
                  scope: continuationScope,
                  cursor: page.nextCursor,
                  ...(listingEndDate ? { listingEndDate } : {}),
                })
              : page.nextCursor,
        },
        results: scored.map(({ candidate, result }) => {
          /** A provider's dedupe key names one item across its collections, within its account. */
          const { dedupeKey } = candidate.document
          return {
            key: dedupeKey
              ? JSON.stringify([account.id, dedupeKey])
              : result.sourceUrl || result.documentId,
            result,
          }
        }),
      }
      recordSearchProviderResult({
        queryIndex: status.queryIndex,
        status: searched.status.status,
        resultCount: searched.results.length,
        ...(degraded
          ? {
              coverage: {
                unverified,
                verificationRateLimited: rateLimited,
                servicePartial: Boolean(session.servicePartial),
                providerPartial: Boolean(page.partial),
                undatedExcluded,
                undatedUnsorted,
                moreUnsorted,
                emptyContinuable,
              },
            }
          : {}),
      })
      return searched
    }
    /** With one provider searched, a second look at an empty search keeps no other results waiting. */
    const soleProvider = new Set(selected.map(({ provider }) => provider)).size === 1
    /** One session per account serves each of its native queries, each reported on its own. */
    const searchAccount = async (account: LiveAccount): Promise<SearchedQuery[]> => {
      const natives = nativesFor(account)
      const statusFor = ({ queryIndex }: NativeTarget) => ({
        accountId: account.id,
        provider: account.provider,
        displayName: account.displayName,
        ...(queryIndex === undefined ? {} : { queryIndex }),
      })
      /** Cancels requests still in flight once the account settles, including after a failure. */
      const settled = new AbortController()
      /** Aborts at the account's own deadline, which starts once it gets a slot to open. */
      const deadline = new AbortController()
      const signal = AbortSignal.any([searchSignal, deadline.signal, settled.signal])
      const failed = (error: unknown, target: NativeTarget): SearchedQuery => {
        input.signal?.throwIfAborted()
        const failure =
          error instanceof NativeSearchError
            ? error
            : signal.aborted
              ? new NativeSearchError(
                  'timeout',
                  'Provider search timed out. Narrow the query or try again.'
                )
              : new NativeSearchError(
                  'unavailable',
                  'This account could not be searched. Check the connection and try again.'
                )
        recordSearchProviderResult(
          { queryIndex: target.queryIndex, status: failure.status, resultCount: 0 },
          error
        )
        /** A provider that refuses a continued query is refusing its cursor, not its syntax. */
        const cursorRefused =
          Boolean(target.native?.cursor) &&
          failure.httpStatus !== undefined &&
          CURSOR_REFUSAL_STATUSES.has(failure.httpStatus)
        return {
          status: {
            ...statusFor(target),
            status: failure.status,
            message: cursorRefused
              ? LIVE_CURSOR_REFUSED_MESSAGE
              : failure.messageFor(target.native?.query),
            retryAfterSeconds: failure.retryAfterSeconds,
          },
          results: [],
        }
      }
      let session: LiveAccountSession | undefined
      try {
        const opened = await openingAccount(async () => {
          const now = Date.now()
          const remaining = Math.min(searchDeadline, now + ACCOUNT_DEADLINE_MS) - now
          if (remaining < ACCOUNT_START_FLOOR_MS) return undefined
          const expiry = AbortSignal.timeout(remaining)
          expiry.addEventListener('abort', () => deadline.abort(expiry.reason), {
            once: true,
            signal: settled.signal,
          })
          signal.throwIfAborted()
          /** Bounds every resolution path, including those that take no signal (admin GitLab, managed OAuth). */
          const resolved = await measureSearchStage('live.resolve', () =>
            waitWithAbort(resolveListedLiveAccount(input, userId, account, signal, pool), signal)
          )
          const opening = openLiveAccountSession({
            owner: input,
            userId,
            resolved,
            policies,
            signal,
            pool,
            emptyRetryUntil: soleProvider ? now + remaining : undefined,
            searches: natives.length,
          })
          /** Opening reads the database, which takes no signal; a session that opens late is closed. */
          session = await measureSearchStage('live.session', () =>
            waitWithAbort(opening, signal)
          ).catch((error: unknown) => {
            opening.then((late) => late.close()).catch(() => {})
            throw error
          })
          return { resolved, session }
        })
        if (!opened)
          return natives.map((target) =>
            failed(
              new NativeSearchError(
                'timeout',
                LIVE_NOT_STARTED_MESSAGE,
                undefined,
                undefined,
                'not_started'
              ),
              target
            )
          )
        const { resolved, session: currentSession } = opened
        return await Promise.all(
          natives.map((target) =>
            withSearchQueryDiagnostics(target.queryIndex, () =>
              searchQuery(account, resolved, currentSession, target.native, statusFor(target))
            ).catch((error) => failed(error, target))
          )
        )
      } catch (error) {
        return natives.map((target) => failed(error, target))
      } finally {
        settled.abort()
        await session?.close()
      }
    }
    let searched: SearchedQuery[]
    try {
      searched = (
        await Promise.all(
          selected.map((account, accountIndex) =>
            withSearchProviderDiagnostics({ provider: account.provider, accountIndex }, () =>
              searchAccount(account)
            )
          )
        )
      ).flat()
    } finally {
      pool.destroy()
    }
    /**
     * A query that names no account reaches each of its provider's, and one that holds nothing it
     * names says why only when every account the query reached says so, and only once, on the
     * first: one that searched it, found something or not, already answered it.
     */
    const reached = new Map<string, SearchedQuery[]>()
    for (const entry of searched) {
      const key = `${entry.status.provider}:${entry.status.queryIndex ?? ''}`
      const group = reached.get(key)
      if (group) group.push(entry)
      else reached.set(key, [entry])
    }
    for (const entries of reached.values()) {
      const [first] = entries
      if (!first || !entries.every((entry) => entry.outOfScope)) continue
      first.status = {
        ...first.status,
        message: joinMessages([first.status.message, ...entries.map((entry) => entry.outOfScope)]),
      }
    }
    /**
     * Reciprocal rank fusion: every result scores 1 / (RRF_K + rank) within its own query, so a
     * document that several queries return sums those scores (once per query) and outranks one
     * found once.
     */
    const fused = new Map<string, { queries: number[]; result: WorkspaceKnowledgeSearchResult }>()
    for (const [query, { results }] of searched.entries()) {
      for (const { key, result } of results) {
        const match = fused.get(key)
        if (!match) fused.set(key, { queries: [query], result })
        else if (!match.queries.includes(query)) {
          match.queries.push(query)
          match.result = {
            ...match.result,
            similarity: match.result.similarity + result.similarity,
          }
        }
      }
    }
    const firstParty = await firstPartySearch
    let firstPartyMatches = 0
    for (const [index, { source, document }] of (firstParty?.documents ?? []).entries()) {
      const documentId = encodeFirstPartyReference(
        { source, id: document.id, kind: document.kind, position: document.position },
        owner
      )
      if (!matchesLiveFilters(document, documentId, source, filters)) continue
      firstPartyMatches++
      fused.set(documentId, {
        queries: [],
        result: resultFor(
          { document, documentId },
          { provider: source, displayName: FIRST_PARTY_SEARCH_SOURCES[source].title },
          index + 1,
          input.query,
          input.resultSecretRegistry
        ),
      })
    }
    const searchedFirstParty = Boolean(firstParty?.searched.length)
    /** A search of one of Sim's own sources reaches no account by design. */
    const nothingSearched =
      noAccountSearched && !(searchedFirstParty && isFirstPartySearchSource(filters?.source ?? ''))
    /** Connecting a source is the advice only when nothing came back from Sim's own sources either. */
    const noConnectedSources =
      allAccounts.length === 0 &&
      !isFirstPartySearchSource(filters?.source ?? '') &&
      firstPartyMatches === 0
    /**
     * Similarity only ranks a result within its own account, so every account's first result would
     * tie; a plain query's terms compare results across accounts, and similarity breaks their ties.
     * Native queries carry provider operators and keep fusion order.
     */
    const relevanceOf =
      dateSorted || queries || !input.query.trim() ? undefined : queryRelevance(input.query)
    const ranked = [...fused.values()]
      .map((entry) => ({
        ...entry,
        relevance: relevanceOf?.(entry.result.documentName ?? '', entry.result.content) ?? [
          0, 0, 0,
        ],
      }))
      .sort(({ relevance: x, result: a }, { relevance: y, result: b }) => {
        if (!dateSorted) {
          return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || b.similarity - a.similarity
        }
        const left = Date.parse(a.sourceDate ?? '')
        const right = Date.parse(b.sourceDate ?? '')
        if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : b.similarity - a.similarity
        if (!Number.isFinite(right)) return -1
        return (direction === 'asc' ? left - right : right - left) || b.similarity - a.similarity
      })
    /**
     * A query's cursor continues after its own page, so it would skip that query's results cut
     * from this merge, including a fused result it shares with another query. Those queries drop
     * the cursor and point to a targeted search instead.
     */
    const truncated = new Set(
      input.rankedByAccount ? [] : ranked.slice(input.topK).flatMap(({ queries }) => queries)
    )
    const shown = ranked.slice(0, input.topK)
    /**
     * Whether an unread later page past `through` could change the results: one would fill any
     * room left below `topK`, or outrank a shown result that sorts past it.
     */
    const overtakes = (through: number) =>
      shown.length < input.topK ||
      shown.some(({ result }) => {
        const date = Date.parse(result.sourceDate ?? '')
        return !Number.isFinite(date) || (direction === 'asc' ? date > through : date < through)
      })
    const accounts: LiveSearchAccountStatus[] = searched.map(
      ({ status: searchedStatus, orderedThrough }, index) => {
        const status =
          orderedThrough !== undefined && overtakes(orderedThrough)
            ? {
                ...searchedStatus,
                status:
                  searchedStatus.status === 'ok' ? ('partial' as const) : searchedStatus.status,
                message: joinMessages([searchedStatus.message, LIVE_DATE_ORDER_MESSAGE]),
              }
            : searchedStatus
        if (!truncated.has(index)) return status
        const { nextCursor: _, ...rest } = status
        return {
          ...rest,
          message: joinMessages([status.message, LIVE_MORE_RANKED_BELOW_MESSAGE]),
        }
      }
    )
    /** Live coverage guides the providers this call searched or tried to search. */
    const guidance = [
      ...(nothingSearched
        ? [
            nothingSearchedGuidance(
              input,
              filters?.source,
              allAccounts.length > 0,
              searchedFirstParty
            ),
          ]
        : []),
      ...(firstParty?.guidance ?? []),
      ...(firstParty?.failed ?? []).map(
        (source) => `${FIRST_PARTY_SEARCH_SOURCES[source].title} could not be searched. Try again.`
      ),
      liveSearchGuidance(
        accounts
          .filter((account) => account.status !== 'reconnect')
          .map(({ provider }) => provider),
        Boolean(input.involving)
      ),
    ].join('\n')
    const unsearched: [LiveAccount[], string, 'ok' | 'unavailable'][] = [
      [eligible.slice(MAX_ACCOUNTS), LIVE_OVER_ACCOUNT_LIMIT_MESSAGE, 'unavailable'],
      [
        searchable.filter((account) => !eligible.includes(account)),
        LIVE_NO_PERSON_FILTER_MESSAGE,
        'unavailable',
      ],
      [undated, LIVE_NO_MODIFIED_DATE_MESSAGE, 'ok'],
      [termless, LIVE_NO_TERMS_MESSAGE, 'unavailable'],
    ]
    for (const [skipped, message, status] of unsearched)
      for (const account of skipped)
        for (const { queryIndex } of nativesFor(account))
          accounts.push({
            accountId: account.id,
            provider: account.provider,
            displayName: account.displayName,
            ...(queryIndex === undefined ? {} : { queryIndex }),
            status,
            message,
          })
    accounts.push(...(await unreachedStatuses))
    for (const [index, account] of accounts.entries())
      if (account.status === 'reconnect')
        accounts[index] = { ...account, connect: connectHint(account.provider, input) }
    const retrievalStatus =
      nothingSearched ||
      firstParty?.failed.length ||
      accounts.some((account) => account.status !== 'ok')
        ? 'partial'
        : 'complete'
    annotateSearchDiagnostics({
      resultCount: Math.min(ranked.length, input.topK),
      retrievalStatus,
      ...(noConnectedSources && !searchedFirstParty
        ? { retrievalReason: 'no_connected_sources' as const }
        : {}),
    })
    void recordSearchActivity({
      surface: input.activitySurface,
      userId,
      scope: resourceScopeFromOwner(input),
      search: [input.query, requestedFilters, input.nativeQueries, input.involving],
      integrations: integrationOutcomes(searched.map(({ status }) => status)),
    })
    return {
      query: input.query,
      results: shown.map(({ result, queries: matched }) => {
        const queryIndexes = [
          ...new Set(
            matched.flatMap((index) => {
              const queryIndex = searched[index]?.status.queryIndex
              return queryIndex === undefined ? [] : [queryIndex]
            })
          ),
        ].sort((a, b) => a - b)
        return queryIndexes.length ? { ...result, queryIndexes } : result
      }),
      retrieval: {
        status: retrievalStatus,
        timedOutLegs: [],
        ...(noConnectedSources
          ? { reason: 'no_connected_sources' as const, connectUrl: liveIntegrationsUrl(input) }
          : {}),
      },
      live: {
        backend: 'live',
        accounts,
        guidance,
      },
    }
  },
})
export const searchLiveKnowledge = instrumentSearchUseCase(
  'knowledge_application',
  liveKnowledgeSearch
)

/**
 * What the reads of one batch share: the member's account listing and the organization's Search
 * policies, each loaded once, as one search loads them. Every document is still resolved, read
 * and verified on its own, and a failed load is tried again by the next read.
 */
export function createLiveReadBatch() {
  const listings = new Map<string, Promise<LiveAccount[]>>()
  const policies = new Map<string, ReturnType<typeof loadLiveSearchPolicies>>()
  const shared = <T>(loads: Map<string, Promise<T>>, key: string, load: () => Promise<T>) => {
    const loaded = loads.get(key)
    if (loaded) return loaded
    const pending = load()
    loads.set(key, pending)
    pending.catch(() => {
      if (loads.get(key) === pending) loads.delete(key)
    })
    return pending
  }
  return {
    accounts: (owner: ResourceOwner, userId: string) =>
      shared(listings, `${userId}:${resourceScopeKey(resourceScopeFromOwner(owner))}`, () =>
        listLiveAccounts(owner, userId)
      ),
    policies: (owner: ResourceOwner) =>
      shared(policies, resourceScopeKey(resourceScopeFromOwner(owner)), () =>
        loadLiveSearchPolicies(owner)
      ),
  }
}

export type LiveReadInput = ResourceOwner & {
  surface?: SearchKnowledgeInput['surface']
  /** Shares the account listing and policies with the batch's other reads. */
  batch?: ReturnType<typeof createLiveReadBatch>
  documentId: string
  filters?: WorkspaceSearchFilters
  limit: number
  /** Lengthens the window past the standard page, as {@link readWindowEnd} sizes it. */
  scaledWindow?: boolean
  startChunkIndex?: number
  startOffset?: number
  resultSecretRegistry: ResolvedSecretTraceRegistry
  signal?: AbortSignal
}

/** Milliseconds one document read may spend resolving its account and calling the provider. */
const READ_DEADLINE_MS = 15_000

function liveProviderName(provider: string): string {
  return isManagedSearchMcpProvider(provider)
    ? MANAGED_MCP_CONNECTORS[provider].name
    : connectorDisplayName(provider)
}

/**
 * Classifies a provider failure during a read so the caller can act on it: a missing or
 * non-readable document, a grant to reconnect, or a transient failure worth retrying.
 * Classified and unrecognized errors pass through unchanged.
 */
function liveReadFailure(error: unknown, provider: string, deadline?: AbortSignal): unknown {
  if (error instanceof OrchestrationError) return error
  const name = liveProviderName(provider)
  if (error instanceof NativeSearchError) {
    if (error.status === 'reconnect')
      return new OrchestrationError(
        'unauthorized',
        `Reconnect ${name} to read this document. ${error.message}`
      )
    if (error.status === 'rate_limited' || error.diagnosticCode === 'outbound_admission')
      return new LiveReadError(error.message, true, error.retryAfterSeconds)
    if (error.status === 'timeout' || error.httpStatus === 408)
      return new LiveReadError(`${name} timed out reading this document. Try again.`, true)
    if (error.httpStatus === 404 || error.httpStatus === 410)
      return new OrchestrationError(
        'not_found',
        `${name} could not find this document. It may have been deleted or moved, may not be a readable page, or may be hidden from your ${name} account. Search again or read a different result.`
      )
    if (error.httpStatus !== undefined && error.httpStatus >= 500)
      return new LiveReadError(
        `${name} is temporarily unavailable (${error.httpStatus}). Try again shortly.`,
        true
      )
    return inheritFailureMarks(new LiveReadError(error.message, false), error)
  }
  if (deadline?.aborted || (error instanceof McpError && error.code === ErrorCode.RequestTimeout))
    return new LiveReadError(
      `${name} took too long to return this document. Try again, or read a different result.`,
      true
    )
  if (isRetryableNetworkError(error))
    return new LiveReadError(
      `${name} did not respond while reading this document. Try again shortly.`,
      true
    )
  return error
}

interface AccountReadInput {
  owner: ResourceOwner
  userId: string
  resolved: ResolvedLiveAccount
  policies: Record<string, unknown>
  signal: AbortSignal
  filters?: WorkspaceSearchFilters
  /** The reference to read within the account's session, or undefined when it holds none. */
  locate(session: LiveAccountSession): ReturnType<LiveAccountSession['locate']>
}

/**
 * Reads one account's document through the boundary every live read crosses: the reference is
 * verified against the member's access and the source settings before its content is fetched, and
 * the fetched document against the settings saved now. Undefined when the account holds no
 * document the reference could name.
 */
async function readAccountDocument({
  owner,
  userId,
  resolved,
  policies,
  signal,
  filters,
  locate,
}: AccountReadInput) {
  const pool = createPinnedConnectionPool()
  let session: LiveAccountSession | undefined
  try {
    const opened = await measureSearchStage('live.session', () =>
      openLiveAccountSession({ owner, userId, resolved, policies, signal, pool })
    )
    session = opened
    const reference = await locate(opened)
    if (!reference) return undefined
    if (!(await measureSearchStage('live.verify', () => opened.verify(reference))))
      throw new OrchestrationError(
        'not_found',
        'Document is outside your organization’s search scope'
      )
    const document = await measureSearchStage('live.read', () => opened.read(reference, filters))
    /** Readers degrade section failures to warnings, so the signal decides cancellation. */
    signal.throwIfAborted()
    const current = await measureSearchStage('live.verify', () => opened.verifyCurrent(document))
    /** A verifier may report a check cut short by cancellation as a normal result. */
    signal.throwIfAborted()
    if (!current)
      throw new OrchestrationError(
        'not_found',
        'Document is outside your organization’s search scope'
      )
    return { reference, document }
  } finally {
    try {
      await session?.close()
    } finally {
      pool.destroy()
    }
  }
}

/** Reads the document a live document ID names, from the account the ID names. */
async function readReferencedDocument(
  input: LiveReadInput,
  userId: string,
  owner: string,
  signal: AbortSignal
) {
  const reference = readLiveReference(input.documentId, owner)
  if (
    (input.filters?.source && input.filters.source !== reference.provider) ||
    (input.filters?.documentIds &&
      !includesLiveDocument(input.filters.documentIds, input.documentId))
  )
    throw new OrchestrationError('not_found', 'Document is outside the selected search filters')
  annotateSearchDiagnostics({ provider: reference.provider })
  const read = await withSearchProviderDiagnostics({ provider: reference.provider }, async () => {
    const [resolved, policies] = await Promise.all([
      measureSearchStage('live.resolve', () =>
        waitWithAbort(
          resolveLiveAccount(
            input,
            userId,
            reference.account,
            signal,
            input.batch?.accounts(input, userId)
          ),
          signal
        )
      ),
      measureSearchStage(
        'live.policies',
        () => input.batch?.policies(input) ?? loadLiveSearchPolicies(input)
      ),
    ])
    if (resolved.account.provider !== reference.provider)
      throw new OrchestrationError('not_found', 'Document account changed')
    const read = await readAccountDocument({
      owner: input,
      userId,
      resolved,
      policies,
      signal,
      filters: input.filters,
      locate: async () => reference,
    })
    if (!read) throw new OrchestrationError('not_found', 'Document not found')
    return { account: resolved.account, document: read.document }
  }).catch((error: unknown) => {
    /** Cancellation by the caller passes through unclassified. */
    throw input.signal?.aborted ? error : liveReadFailure(error, reference.provider, signal)
  })
  return { documentId: input.documentId, reference, ...read }
}

/** The most accounts one link read tries before giving up. */
const MAX_LINK_ACCOUNTS = 5

/**
 * Reads the document a pasted link names from the first of the reader's own accounts that holds
 * it. The link only selects a location: each account resolves it within its own grant, and the
 * read crosses the same verification as a read by document ID, so a link never reaches a
 * document the reader's search could not return. The result is named by the document ID a search
 * of that account mints, so a continuation reads by ID. Accounts are tried in listing order; when
 * administrator GitLab sources imported the linked project, the reader's own GitLab accounts come
 * first, then those sources, then the rest.
 */
async function readLinkedDocument(
  input: LiveReadInput,
  userId: string,
  links: DocumentLink[],
  owner: string,
  signal: AbortSignal
) {
  const providers = new Set(links.map((link) => link.provider))
  const sourceNames = [...providers].map(liveProviderName).join(' or ')
  const [accounts, policies] = await Promise.all([
    measureSearchStage('live.resolve', () =>
      waitWithAbort(input.batch?.accounts(input, userId) ?? listLiveAccounts(input, userId), signal)
    ),
    measureSearchStage(
      'live.policies',
      () => input.batch?.policies(input) ?? loadLiveSearchPolicies(input)
    ),
  ]).catch((error: unknown) => {
    /** Cancellation by the caller passes through unclassified. */
    throw input.signal?.aborted ? error : liveReadFailure(error, links[0]?.provider ?? '', signal)
  })
  const matching = accounts.filter(
    (account) =>
      links.some((link) => link.provider === account.provider) &&
      (!input.filters?.source || input.filters.source === account.provider)
  )
  const linkedProjects = links.flatMap((link) => {
    if (link.provider !== 'gitlab' || !link.host) return []
    const path = 'repository' in link ? link.repository : link.reference.container
    return path ? [{ host: link.host, path }] : []
  })
  const holding =
    matching.length > 1 && linkedProjects.length
      ? await waitWithAbort(adminGitLabAccountsHolding(matching, linkedProjects), signal).catch(
          (error: unknown) => {
            throw input.signal?.aborted ? error : liveReadFailure(error, 'gitlab', signal)
          }
        )
      : new Set<string>()
  /** The reader's own GitLab accounts stay ahead of the sources moved forward. */
  const personal = (account: LiveAccount) =>
    account.provider === 'gitlab' && account.type !== 'admin_source'
  const candidates = (
    holding.size
      ? [
          ...matching.filter(personal),
          ...matching.filter((account) => holding.has(account.id)),
          ...matching.filter((account) => !personal(account) && !holding.has(account.id)),
        ]
      : matching
  ).slice(0, MAX_LINK_ACCOUNTS)
  if (!candidates.length)
    throw new OrchestrationError(
      'not_found',
      `No connected ${sourceNames} account can open this link. Connect one for Search, or search for the document instead.`
    )
  let failure: unknown
  let hostReached = false
  let sourceReached = false
  for (const account of candidates) {
    annotateSearchDiagnostics({ provider: account.provider })
    try {
      const read = await withSearchProviderDiagnostics({ provider: account.provider }, async () =>
        readAccountDocument({
          owner: input,
          userId,
          resolved: await waitWithAbort(
            resolveListedLiveAccount(input, userId, account, signal),
            signal
          ),
          policies,
          signal,
          filters: input.filters,
          async locate(session) {
            for (const link of links) {
              const located = await session.locate(link)
              if (located) return located
              const shares = session.sharesHost(link)
              hostReached ||= shares
              sourceReached ||= shares && account.type === 'admin_source'
            }
            return undefined
          },
        })
      )
      if (!read) continue
      /** The reader's own location fields, so the ID matches the one a search of the account mints. */
      const { id, container, kind } = read.document
      const reference = {
        account: read.document.accountId ?? account.id,
        provider: account.provider,
        ...read.reference,
        ...(id ? { id } : {}),
        ...(container ? { container } : {}),
        ...(kind ? { kind } : {}),
      }
      return {
        documentId: encodeLiveReference(reference, owner),
        reference,
        account,
        document: read.document,
      }
    } catch (error) {
      if (input.signal?.aborted) throw error
      const classified = liveReadFailure(error, account.provider, signal)
      /** A specific reason from one account says more than another account not holding it. */
      if (failure === undefined || isNotFound(failure)) failure = classified
      if (signal.aborted) break
    }
  }
  // A project the sources hold but the reader isn't granted reads as one no source holds: a link
  // never reveals which projects an organization's sources hold. That says more than the reader's
  // own account not finding the project.
  if (failure !== undefined && !(sourceReached && isNotFound(failure))) throw failure
  throw new OrchestrationError(
    'not_found',
    matching.length > candidates.length
      ? `None of the first ${MAX_LINK_ACCOUNTS} of your ${matching.length} connected ${sourceNames} accounts reaches this link. Search for the document instead.`
      : sourceReached
        ? 'This GitLab project isn’t available to you in Search. It may not be shared with you, or your organization’s GitLab sources may not include it. Search for the document instead.'
        : hostReached
          ? `Search cannot open this link with your connected ${sourceNames} account. Search for the document instead.`
          : `This link is not on a site, workspace or host your connected ${sourceNames} account reaches. Search for the document instead.`
  )
}

const isNotFound = (error: unknown) =>
  error instanceof OrchestrationError && error.code === 'not_found'

/** Reads a document Sim itself holds, such as a meeting. */
async function readFirstPartyDocument(
  input: LiveReadInput,
  asker: FirstPartyAsker,
  owner: string,
  signal: AbortSignal
) {
  const reference = readFirstPartyReference(input.documentId, owner)
  const document = await waitWithAbort(readFirstParty(asker, reference), signal)
  return {
    documentId: input.documentId,
    reference: { provider: reference.source, kind: reference.kind },
    account: { displayName: FIRST_PARTY_SEARCH_SOURCES[reference.source].title },
    document,
  }
}

const liveDocumentRead = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.readDocument,
  resolveContext: ({ input }: { input: LiveReadInput }) => resolveKnowledgeOwnerContext(input),
  async execute({ principal, input, seatClass }) {
    /** Live provider documents carry no stored provenance; they are projected through `safeContent`. */
    await admitContent(principal, [])
    // actorless-unsupported: a live read uses the person's own connected accounts; a workflow run reaches it only as its person, and one without is refused before it gets an organization principal.
    const userId = requirePrincipalSubjectUserId(principal)
    if (input.organizationId) await requireOrganizationSearchAvailable(input.organizationId)
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 8)
      throw new OrchestrationError('validation', 'Invalid document read limit')
    if (input.startChunkIndex && input.startChunkIndex !== 0)
      throw new OrchestrationError(
        'validation',
        'Live documents use chunk index zero; continue using next.startOffset'
      )
    const owner = liveReferenceOwner(userId, resourceScopeKey(resourceScopeFromOwner(input)))
    const deadline = AbortSignal.timeout(READ_DEADLINE_MS)
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline
    const links = parseDocumentLinks(input.documentId)
    if (links && !links.length)
      throw new OrchestrationError(
        'validation',
        `Sim cannot read this link directly. Links to ${LINKABLE_SOURCES} items read; for anything else, search for the document by its title.`
      )
    annotateSearchDiagnostics({ fromLink: Boolean(links) })
    const { documentId, reference, account, document } = links
      ? await readLinkedDocument(input, userId, links, owner, signal)
      : isFirstPartyReference(input.documentId)
        ? await readFirstPartyDocument(input, { principal, owner: input, seatClass }, owner, signal)
        : await readReferencedDocument(input, userId, owner, signal)
    if (!matchesLiveFilters(document, documentId, reference.provider, input.filters))
      throw new OrchestrationError('not_found', 'Document is outside the selected search filters')
    const content = safeContent(document.content, input.resultSecretRegistry)
    const start = input.startOffset ?? 0
    if (!Number.isSafeInteger(start) || start < 0 || start > content.length)
      throw new OrchestrationError(
        'validation',
        'This document changed. Read again from the beginning'
      )
    const end = readWindowEnd(content, start, input.scaledWindow)
    annotateSearchDiagnostics({
      documentKind: documentKindLabel(document.kind ?? reference.kind),
      contentCharacters: content.length,
      returnedCharacters: end - start,
      hasMore: end < content.length,
    })
    return {
      documentId,
      knowledgeBaseId: '',
      knowledgeBaseName: account.displayName,
      documentName: safeContent(document.title, input.resultSecretRegistry),
      sourceUrl: isKnowledgeSourceUrl(document.url) ? document.url : null,
      connectorType: reference.provider,
      sourceModifiedAt: document.modifiedAt ?? null,
      sourceDate: sourceDate(document, reference.provider) ?? null,
      ...(document.containerName
        ? { sourceContainerName: safeContent(document.containerName, input.resultSecretRegistry) }
        : {}),
      ...(document.containerUrl && isKnowledgeSourceUrl(document.containerUrl)
        ? { sourceContainerUrl: document.containerUrl }
        : {}),
      chunks: [
        {
          chunkIndex: 0,
          content: content.slice(start, end),
          startOffset: start,
          endOffset: end,
          totalCharacters: content.length,
        },
      ],
      hasMore: end < content.length,
      next: end < content.length ? { startChunkIndex: 0, startOffset: end } : null,
    }
  },
})

export const readLiveDocument = instrumentReadUseCase(liveDocumentRead)

/** Metadata only; the provider's token is still reauthorized at search/read time. */
export const listLiveSearchAccounts = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.listPersonalSearchIntegrations,
  resolveContext: ({ input }: { input: ResourceOwner }) => resolveKnowledgeOwnerContext(input),
  async execute({ principal, input, seatClass }) {
    if (input.organizationId) await requireOrganizationSearchAvailable(input.organizationId)
    const [accounts, firstParty] = await Promise.all([
      // actorless-unsupported: lists the person's own connected accounts; this operation admits only a session or Mothership acting for a member, never a workflow run.
      listLiveAccounts(input, requirePrincipalSubjectUserId(principal)),
      availableFirstParty({ principal, owner: input, seatClass }),
    ])
    return {
      backend: 'live' as const,
      accounts: accounts.map(({ id, provider, providerId, displayName, scopes }) => ({
        credentialId: id,
        provider,
        providerId,
        displayName,
        searchPermission:
          provider === 'slack' && !scopes.includes('search:read.public')
            ? 'reconnect_for_rts'
            : 'provider_checked_at_search',
      })),
      guidance: [
        liveSearchGuidance(accounts.map((account) => account.provider)),
        ...firstParty.map(
          (source) =>
            `Search also covers the person's ${FIRST_PARTY_SEARCH_SOURCES[source].title}, as source ${source}.`
        ),
      ].join('\n'),
    }
  },
})
