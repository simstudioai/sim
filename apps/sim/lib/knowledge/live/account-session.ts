import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import type { ResourceOwner } from '@/lib/core/resource-scope'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import type { PinnedConnectionPool } from '@/lib/core/security/input-validation.server'
import type { ResolvedLiveAccount } from '@/lib/knowledge/live/accounts'
import { readCodaMcp, searchCodaMcp } from '@/lib/knowledge/live/coda-mcp'
import { openCustomSourceSession } from '@/lib/knowledge/live/custom-source-session'
import { readFirefliesMcp, searchFirefliesMcp } from '@/lib/knowledge/live/fireflies-mcp'
import { createAdminGitLabSession } from '@/lib/knowledge/live/gitlab-admin'
import { readGranolaMcp, searchGranolaMcp } from '@/lib/knowledge/live/granola-mcp'
import { readHexMcp, searchHexMcp } from '@/lib/knowledge/live/hex-mcp'
import {
  createNativeClient,
  NATIVE_SEARCH_REQUEST_BUDGET,
  NativeSearchError,
  withRequestSignal,
} from '@/lib/knowledge/live/http'
import { readHubSpotMcp, searchHubSpotMcp } from '@/lib/knowledge/live/hubspot-mcp'
import { type DocumentLink, isOnHost, locateDocumentLink } from '@/lib/knowledge/live/links'
import { readLucidMcp, searchLucidMcp } from '@/lib/knowledge/live/lucid-mcp'
import { createManagedSearchMcpClient } from '@/lib/knowledge/live/managed-mcp'
import { isManagedSearchMcpProvider } from '@/lib/knowledge/live/managed-mcp-config'
import { readNotionMcp, searchNotionMcp } from '@/lib/knowledge/live/notion-mcp'
import { createPolicyVerifier } from '@/lib/knowledge/live/policy'
import { type LiveSearchPolicy, requiresScopedRetrieval } from '@/lib/knowledge/live/policy-schema'
import { livePolicyFor, loadLiveSearchPolicies } from '@/lib/knowledge/live/policy-store'
import { isSearchProviderEnabled } from '@/lib/knowledge/live/provider-rollout'
import {
  activityNativeProvider,
  previewNativeText,
  readNativeProvider,
  requiresEveryTerm,
  searchNativeProvider,
} from '@/lib/knowledge/live/providers'
import { searchWithinPolicy } from '@/lib/knowledge/live/scoped-search'
import { connectedUserId, connectedUserIdBesideSearch } from '@/lib/knowledge/live/self-identity'
import { createLiveServiceSession } from '@/lib/knowledge/live/service-session'
import { searchWithAnyTermFallback } from '@/lib/knowledge/live/term-fallback'
import type {
  LiveAccount,
  NativeActivityInput,
  NativeActivityPage,
  NativeDocument,
  NativePage,
  NativeSearchInput,
} from '@/lib/knowledge/live/types'
import { readZoomMcp, searchZoomMcp } from '@/lib/knowledge/live/zoom-mcp'
import { LIVE_SEARCH_PROVIDER_CATALOG } from '@/lib/knowledge/search/live-provider-catalog'

type Reference = Pick<
  NativeDocument,
  'id' | 'container' | 'kind' | 'revision' | 'threadId' | 'accessMetadata' | 'connectionBinding'
>

/**
 * Whether a failed link lookup is an answer about the project itself (not found, forbidden, or on
 * another branch) rather than an outage, rate limit, spent request budget, or invalid credential
 * that says nothing about it.
 */
function isProjectAnswer(error: unknown): boolean {
  if (!(error instanceof NativeSearchError)) return false
  if (error.status === 'reconnect') return error.httpStatus === 403
  return (
    error.status === 'unavailable' &&
    error.diagnosticCode !== 'request_budget_exceeded' &&
    error.diagnosticCode !== 'outbound_admission' &&
    (error.httpStatus === undefined || error.httpStatus < 500)
  )
}

/** Connections a member signs in to as themselves. */
const MEMBER_ACCOUNT_TYPES = new Set<LiveAccount['type']>([
  'oauth',
  'managed_oauth',
  'personal_token',
])

/** One member account's provider clients and the source boundary that bounds its results. */
export interface LiveAccountSession {
  /** The effective policy: the service source's settings in service mode, else the member's. */
  policy: LiveSearchPolicy
  /** Service verification covered a bounded subset of the source's configured users. */
  servicePartial: boolean
  /** Releases the operation-owned provider transport after all reads and checks settle. */
  close(): Promise<void>
  search(input: NativeSearchInput): Promise<NativePage>
  /**
   * The connected person's own activity under the effective policy. Its entries are candidates:
   * each is verified against the source boundary like a search result before it is returned.
   */
  activity(input: Omit<NativeActivityInput, 'policy'>): Promise<NativeActivityPage>
  /** True only when the document is inside the source boundary and the member may read it. */
  verify(document: Reference): Promise<boolean>
  read(reference: Reference, filters?: WorkspaceSearchFilters): Promise<NativeDocument>
  /**
   * The reference a pasted link names within this account, bound like a search result's, or
   * undefined when the link names another provider, site, host or workspace. Not a permission
   * check: a located reference is verified like any other before it is read.
   */
  locate(link: DocumentLink): Promise<Reference | undefined>
  /**
   * Whether a GitLab link names this account's own host. Compares hosts only, so it says nothing
   * about whether the linked project exists.
   */
  sharesHost(link: DocumentLink): boolean
  /**
   * Full text of a search result whose provider returned only an excerpt or metadata; `signal`
   * cancels the read when its preview is no longer wanted.
   */
  previewText(document: NativeDocument, signal: AbortSignal): Promise<string | undefined>
  /**
   * True when `verify` spends requests from the member budget `previewText` also draws on, so a
   * preview read before verification finishes could leave a later result unverified.
   */
  verifySharesPreviewBudget: boolean
  /** Checks a fetched document against the source settings saved now, not at session start. */
  verifyCurrent(document: NativeDocument): Promise<boolean>
}

interface OpenLiveAccountSessionInput {
  owner: ResourceOwner
  userId: string
  resolved: ResolvedLiveAccount
  policies: Record<string, unknown>
  signal: AbortSignal
  pool?: PinnedConnectionPool
  /** Until when, in epoch milliseconds, an empty search may look again; absent, it never does. */
  emptyRetryUntil?: number
  /** Native searches this session serves; each gets the budget a separate call would have. */
  searches?: number
}

/**
 * Opens the clients a search or read of one account needs: the member's provider client (or
 * managed MCP client), an administrator GitLab session, and the source verifier. Search and read
 * share this so both apply exactly the same boundary.
 */
export async function openLiveAccountSession(
  input: OpenLiveAccountSessionInput
): Promise<LiveAccountSession> {
  const { owner, userId, resolved, signal } = input
  const { account } = resolved
  if (account.type === 'custom_mcp') return openCustomSourceSession({ ...input, account })
  const provider = account.provider
  const connectionBinding = 'connectionBinding' in resolved ? resolved.connectionBinding : undefined
  const bind = (document: NativeDocument): NativeDocument =>
    connectionBinding ? { ...document, connectionBinding } : document
  if (!(await isSearchProviderEnabled(provider, resourceScopeFromOwner(owner))))
    throw new NativeSearchError(
      'unavailable',
      'This Search provider is not available for this organization'
    )
  const origin =
    'origin' in resolved ? resolved.origin : LIVE_SEARCH_PROVIDER_CATALOG[provider].origin
  if (!origin)
    throw new NativeSearchError('reconnect', 'Reconnect this provider to restore its API host.')
  const client =
    account.type === 'managed_mcp'
      ? null
      : createNativeClient({
          origin,
          credentialHeaders:
            'credentialHeaders' in resolved ? resolved.credentialHeaders : undefined,
          accessToken: resolved.accessToken,
          signal,
          pool: input.pool,
          requestBudget: NATIVE_SEARCH_REQUEST_BUDGET * (input.searches ?? 1),
        })
  const admin =
    'adminSource' in resolved && client
      ? await createAdminGitLabSession({
          owner,
          userId,
          source: resolved.adminSource,
          combined: resolved.combined,
          token: resolved.accessToken,
          client,
          signal,
          emptyRetryUntil: input.emptyRetryUntil,
        })
      : undefined
  const openMcp = async () => {
    if (client) return undefined
    if (!isManagedSearchMcpProvider(provider))
      throw new NativeSearchError(
        'unavailable',
        'This provider does not support managed MCP Search.'
      )
    return createManagedSearchMcpClient(owner, userId, account.id, provider, signal, {
      searches: input.searches,
      // Their arguments don't depend on the advertised schemas, and their adapters check every field used.
      callWhileListing: provider === 'hex' || provider === 'lucid' || provider === 'zoom',
    })
  }
  const memberPolicy = livePolicyFor(input.policies, provider)
  const mcp = await openMcp()
  const searchMcp = (search: NativeSearchInput) => {
    if (!mcp) throw new NativeSearchError('unavailable', 'Managed MCP connection unavailable.')
    switch (provider) {
      case 'coda':
        return searchCodaMcp(mcp, search)
      case 'fireflies':
        return searchFirefliesMcp(mcp, search)
      case 'granola':
        return searchGranolaMcp(mcp, search)
      case 'hex':
        return searchHexMcp(mcp, search)
      case 'notion':
        return searchNotionMcp(mcp, search)
      case 'hubspot':
        return searchHubSpotMcp(mcp, search)
      case 'lucid':
        return searchLucidMcp(mcp, search)
      case 'zoom':
        return searchZoomMcp(mcp, search)
      default:
        throw new NativeSearchError('unavailable', 'Unsupported managed MCP provider.')
    }
  }
  const readMcp = (reference: Reference) => {
    const { id } = reference
    if (!mcp) throw new NativeSearchError('unavailable', 'Managed MCP connection unavailable.')
    switch (provider) {
      case 'coda':
        return readCodaMcp(mcp, id)
      case 'fireflies':
        return readFirefliesMcp(mcp, id)
      case 'granola':
        return readGranolaMcp(mcp, id)
      case 'hex':
        return readHexMcp(mcp, reference)
      case 'notion':
        return readNotionMcp(mcp, id)
      case 'hubspot':
        return readHubSpotMcp(mcp, id)
      case 'lucid':
        return readLucidMcp(mcp, reference)
      case 'zoom':
        return readZoomMcp(mcp, id, reference.revision)
      default:
        throw new NativeSearchError('unavailable', 'Unsupported managed MCP provider.')
    }
  }

  /** A service source replaces the member policy and verifies with its own credential. */
  const sourceBoundary = async (memberPolicy: LiveSearchPolicy, fresh = false) => {
    const service = await createLiveServiceSession({
      owner,
      userId,
      provider,
      policy: memberPolicy,
      member: client,
      mcp,
      signal,
      pool: input.pool,
    })
    if (service) return { ...service, spendsMemberBudget: service.spendsMemberBudget === true }
    const verifyPolicy = createPolicyVerifier(provider, memberPolicy, client, origin, mcp, {
      fresh,
    })
    return {
      policy: memberPolicy,
      partial: false,
      scopeSearch: undefined,
      spendsMemberBudget: requiresScopedRetrieval(provider, memberPolicy),
      verify: (document: Reference) => verifyPolicy(document, document.accessMetadata),
    }
  }
  const boundary = await sourceBoundary(memberPolicy).catch(async (error: unknown) => {
    await mcp?.close()
    throw error
  })

  const verify: LiveAccountSession['verify'] = async (document) => {
    if (connectionBinding && document.connectionBinding !== connectionBinding) return false
    if (!(await boundary.verify(document))) return false
    return !admin || admin.verify(document, document.accessMetadata)
  }

  return {
    async close() {
      await mcp?.close()
    },
    policy: boundary.policy,
    servicePartial: boundary.partial,
    verifySharesPreviewBudget: boundary.spendsMemberBudget,
    async search(search) {
      const searchOnce = async (request: NativeSearchInput): Promise<NativePage> => {
        const scoped = boundary.scopeSearch ? boundary.scopeSearch(request) : request
        if (scoped === null) return { documents: [] }
        if (admin) return admin.search(scoped)
        return searchWithinPolicy(provider, client, scoped, (native) =>
          client ? searchNativeProvider(provider, client, native, origin) : searchMcp(native)
        )
      }
      /** Providers see the session's cancellation, whatever its reason, on every request. */
      const request = { ...search, signal: search.signal ?? signal, accountId: account.id }
      // Only the member's own connection, not a service account or an administrator's, is them.
      const identifiesSelf =
        search.contributors && client && !admin && MEMBER_ACCOUNT_TYPES.has(account.type)
      const lookupSelf = identifiesSelf
        ? () => connectedUserId(provider, client, request.signal)
        : undefined
      const searching =
        client && requiresEveryTerm(provider)
          ? searchWithAnyTermFallback(searchOnce, request, signal)
          : searchOnce(request)
      /** Started alongside the search where it may be, and awaited after it, so a search failure wins. */
      const earlySelf =
        lookupSelf && connectedUserIdBesideSearch(provider) ? lookupSelf() : undefined
      earlySelf?.catch(() => {})
      const found = await searching
      const selfUserId = lookupSelf ? await (earlySelf ?? lookupSelf()) : undefined
      const page = selfUserId ? { ...found, selfUserId } : found
      return connectionBinding ? { ...page, documents: page.documents.map(bind) } : page
    },
    async activity(request) {
      if (!client)
        throw new NativeSearchError('unavailable', 'This source does not report activity.')
      const scoped = { ...request, policy: boundary.policy, signal: request.signal ?? signal }
      const page = admin
        ? await admin.activity(scoped)
        : await activityNativeProvider(provider, client, scoped)
      if (!connectionBinding) return page
      return {
        ...page,
        streams: page.streams.map((stream) => ({
          ...stream,
          events: stream.events.map((event) => ({ ...event, document: bind(event.document) })),
        })),
      }
    },
    verify,
    async read(reference, filters) {
      if (admin) return admin.read(reference)
      if (client)
        return bind(
          await readNativeProvider(provider, client, reference, {
            policy: boundary.policy,
            origin,
            filters,
            signal,
            verify: boundary.verify,
          })
        )
      return readMcp(reference)
    },
    async locate(link) {
      if (link.provider !== provider) return undefined
      if (admin) {
        /**
         * The administrator's token sees projects the reader may not, so a link reads as
         * unreachable unless the reader may open it: no project's existence or branch leaks.
         */
        const located = await locateDocumentLink(link, { client, origin }).catch(
          (error: unknown) => {
            signal.throwIfAborted()
            if (!isProjectAnswer(error)) throw error
            return undefined
          }
        )
        return located && (await verify(located)) ? located : undefined
      }
      const located = await locateDocumentLink(link, { client, origin })
      return located && (connectionBinding ? { ...located, connectionBinding } : located)
    },
    sharesHost: (link) =>
      link.provider === 'gitlab' && provider === 'gitlab' && isOnHost(link, origin),
    async previewText(document, previewSignal) {
      if (admin || !client) return undefined
      return previewNativeText(provider, withRequestSignal(client, previewSignal), document)
    },
    async verifyCurrent(document) {
      if (!(await isSearchProviderEnabled(provider, resourceScopeFromOwner(owner)))) return false
      const current = await sourceBoundary(
        livePolicyFor(await loadLiveSearchPolicies(owner), provider),
        true
      )
      const { id, container, kind } = document
      if (!(await current.verify({ id, container, kind }))) return false
      for (const dependency of document.accessDependencies ?? []) {
        signal.throwIfAborted()
        if (!(await current.verify(dependency))) return false
      }
      return true
    },
  }
}
