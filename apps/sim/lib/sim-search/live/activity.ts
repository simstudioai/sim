import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { canonicalJson } from '@sim/utils/object'
import { truncateAtCodePoint } from '@sim/utils/string'
import {
  DEFAULT_ACTIVITY_TOP_K,
  type ListMyActivityResult,
  type LiveSearchProvider,
  type LiveSourceStatus,
  listMyActivityInputSchema,
  MAX_ACTIVITY_WINDOW_DAYS,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { fingerprint, instantScopePart } from '@/lib/api/cursor-binding'
import { admitContent } from '@/lib/core/application'
import { env } from '@/lib/core/config/env'
import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { resourceScopeFromOwner, resourceScopeKey } from '@/lib/core/resource-scope'
import { createPinnedConnectionPool } from '@/lib/core/security/input-validation.server'
import { createConcurrencyLimit, waitWithAbort } from '@/lib/core/utils/concurrency'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeOrganizationContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { listOrganizationSearchApprovals } from '@/lib/knowledge/search/integration-policy'
import { isKnowledgeSourceUrl } from '@/lib/knowledge/search/source-url'
import { openLiveAccountSession } from '@/lib/sim-search/live/account-session'
import { listLiveAccounts, resolveListedLiveAccount } from '@/lib/sim-search/live/accounts'
import {
  type AccountActivity,
  type ActivityBound,
  type ActivityEntry,
  mergeActivityPage,
  readActivityCursor,
  writeActivityCursor,
} from '@/lib/sim-search/live/activity-page'
import {
  candidateFor,
  compareAccounts,
  type LiveCandidate,
  liveIntegrationsUrl,
  safeContent,
  verifyCandidates,
} from '@/lib/sim-search/live/application'
import { NativeSearchError } from '@/lib/sim-search/live/http'
import { loadLiveSearchPolicies } from '@/lib/sim-search/live/policy-store'
import {
  LIVE_SEARCH_PROVIDER_CATALOG,
  LIVE_SEARCH_PROVIDER_IDS,
} from '@/lib/sim-search/live/provider-catalog'
import { supportsActivity } from '@/lib/sim-search/live/providers'
import { liveReferenceOwner } from '@/lib/sim-search/live/reference'
import type { LiveAccount, NativeActivityEvent } from '@/lib/sim-search/live/types'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('LiveActivity')

const DAY_MS = 86_400_000
const DEFAULT_WINDOW_DAYS = 7
/** Accounts one call reads, as one search does. */
const MAX_ACTIVITY_ACCOUNTS = 20
/** Accounts resolving their credential and opening their session at once, as for search. */
const ACCOUNT_OPEN_CONCURRENCY = 6
/** Milliseconds a whole call may take, and one account once it gets a slot, as for search. */
const ACTIVITY_DEADLINE_MS = 20_000
const ACCOUNT_DEADLINE_MS = 12_000
/** Characters of each entry's text the caller sees; read_document returns the rest. */
const SNIPPET_CHARACTERS = 300
/** Raw items each provider listing reads per page; at least a page's worth of entries. */
const MIN_STREAM_ITEMS = 20

export interface ListMyActivityInput {
  organizationId: string
  startDate?: string
  endDate?: string
  source?: LiveSearchProvider
  topK?: number
  cursor?: string
  signal?: AbortSignal
  resultSecretRegistry?: ResolvedSecretTraceRegistry
}

export function isMyActivityEnabled(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('my-activity', { orgId: organizationId })
}

const INVALID_CURSOR_MESSAGE =
  'Invalid cursor. Continue with the same startDate, endDate, source and topK, or start again without a cursor.'

/** The window a first page reads: the requested bounds, defaulted and clamped to now. */
function resolveWindow(input: ListMyActivityInput, now: number) {
  const requestedEnd = input.endDate ? Date.parse(input.endDate) : now
  const end = Math.min(requestedEnd, now)
  const start = input.startDate ? Date.parse(input.startDate) : end - DEFAULT_WINDOW_DAYS * DAY_MS
  if (!Number.isFinite(start) || !Number.isFinite(end))
    throw new OrchestrationError('validation', 'startDate and endDate must be ISO datetimes')
  if (start >= end)
    throw new OrchestrationError(
      'validation',
      input.startDate && start >= now
        ? 'startDate is in the future; activity covers only what already happened.'
        : 'endDate must be after startDate.'
    )
  if (end - start > MAX_ACTIVITY_WINDOW_DAYS * DAY_MS)
    throw new OrchestrationError(
      'validation',
      `The window spans at most ${MAX_ACTIVITY_WINDOW_DAYS} days.`
    )
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() }
}

/** The connection a source's status asks the caller to make. */
function connectHint(provider: LiveSearchProvider, organizationId: string) {
  return {
    providerId: LIVE_SEARCH_PROVIDER_CATALOG[provider].credentialProviderIds[0] ?? provider,
    url: liveIntegrationsUrl({ organizationId }),
  }
}

/** An account's own activity as entries ready to merge, keyed within the account. */
interface Entry extends ActivityEntry {
  event: NativeActivityEvent
  documentId: string
}

/** The seen-key of an entry: short and opaque, since a cursor carries it. */
function entryKey(event: NativeActivityEvent): string {
  return fingerprint(
    JSON.stringify([event.action, event.document.dedupeKey ?? event.document.id])
  ).slice(0, 16)
}

type AccountRead =
  | {
      account: LiveAccount
      ok: true
      streams: { entries: Entry[]; more: boolean; scannedTo?: string }[]
      partial: boolean
      message?: string
    }
  | { account: LiveAccount; ok: false; error: NativeSearchError }

function failureStatus(
  account: LiveAccount,
  error: NativeSearchError,
  organizationId: string
): LiveSourceStatus {
  const base = {
    source: account.provider,
    accountId: account.id,
    displayName: account.displayName,
    message: error.message,
  }
  if (error.status === 'reconnect')
    return { ...base, status: 'reconnect', connect: connectHint(account.provider, organizationId) }
  return {
    ...base,
    status: 'failed',
    reason: error.status,
    ...(error.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: error.retryAfterSeconds }),
  }
}

/**
 * The caller's own activity across the sources they connected in this organization, newest
 * first, read live from each provider with the caller's own connection. Always the person the
 * principal represents; a principal without one is refused.
 */
export const listMyActivity = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.listActivity,
  resolveContext: ({ input }: { input: ListMyActivityInput }) =>
    resolveKnowledgeOrganizationContext({ organizationId: input.organizationId }),
  async execute({ principal, input }): Promise<ListMyActivityResult> {
    const userId = requirePrincipalSubjectUserId(principal)
    /** Live provider results carry no stored provenance; they are projected through `safeContent`. */
    await admitContent(principal, [])
    const { organizationId } = input
    await requireOrganizationSearchAvailable(organizationId)
    if (!(await isMyActivityEnabled(organizationId)))
      throw new OrchestrationError(
        'forbidden',
        'Activity listing is not enabled for this organization'
      )
    const parsed = listMyActivityInputSchema.parse({
      startDate: input.startDate,
      endDate: input.endDate,
      source: input.source,
      topK: input.topK,
      cursor: input.cursor,
    })
    const topK = parsed.topK ?? DEFAULT_ACTIVITY_TOP_K
    const owner = { organizationId }
    const referenceOwner = liveReferenceOwner(
      userId,
      resourceScopeKey(resourceScopeFromOwner(owner))
    )
    const scope = fingerprint(
      canonicalJson({
        user: userId,
        organizationId,
        startDate: instantScopePart(parsed.startDate),
        endDate: instantScopePart(parsed.endDate),
        source: parsed.source,
        topK,
      })
    )
    const cursor = parsed.cursor
      ? readActivityCursor(parsed.cursor, scope, env.BETTER_AUTH_SECRET)
      : undefined
    if (parsed.cursor && !cursor) throw new OrchestrationError('validation', INVALID_CURSOR_MESSAGE)
    const window = cursor ?? resolveWindow(parsed, Date.now())
    input.signal?.throwIfAborted()

    const [policies, connected, approvals] = await Promise.all([
      loadLiveSearchPolicies(owner),
      listLiveAccounts(owner, userId),
      listOrganizationSearchApprovals(organizationId),
    ])
    const accounts = connected
      .filter((account) => !parsed.source || account.provider === parsed.source)
      .sort(compareAccounts)
    const statuses: (LiveSourceStatus & { itemCount: number })[] = []
    if (!cursor)
      for (const provider of LIVE_SEARCH_PROVIDER_IDS) {
        if (parsed.source && provider !== parsed.source) continue
        if (!supportsActivity(provider) || approvals.get(provider) !== true) continue
        if (accounts.some((account) => account.provider === provider)) continue
        statuses.push({
          source: provider,
          status: 'not_connected',
          message: `Connect your ${provider} account to include it.`,
          connect: connectHint(provider, organizationId),
          itemCount: 0,
        })
      }
    const readable = (account: LiveAccount) =>
      supportsActivity(account.provider) &&
      account.type !== 'managed_mcp' &&
      account.type !== 'admin_source'
    if (!cursor)
      for (const account of accounts.filter((candidate) => !readable(candidate)))
        statuses.push({
          source: account.provider,
          accountId: account.id,
          displayName: account.displayName,
          status: 'unsupported',
          message: 'This source does not report activity yet.',
          itemCount: 0,
        })
    const eligible = accounts.filter(readable)
    const selected = cursor
      ? eligible.filter((account) => cursor.accounts[account.id])
      : eligible.slice(0, MAX_ACTIVITY_ACCOUNTS)
    if (!cursor)
      for (const account of eligible.slice(MAX_ACTIVITY_ACCOUNTS))
        statuses.push({
          source: account.provider,
          accountId: account.id,
          displayName: account.displayName,
          status: 'failed',
          reason: 'unavailable',
          message: `One call reads at most ${MAX_ACTIVITY_ACCOUNTS} accounts. Pass source to read this one.`,
          itemCount: 0,
        })
    const boundOf = (account: LiveAccount): ActivityBound =>
      cursor?.accounts[account.id] ?? { end: window.end, seen: [] }

    const deadline = AbortSignal.timeout(ACTIVITY_DEADLINE_MS)
    const callSignal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline
    const opening = createConcurrencyLimit(ACCOUNT_OPEN_CONCURRENCY)
    const pool = createPinnedConnectionPool()
    const streamItems = Math.max(MIN_STREAM_ITEMS, topK)
    const readAccount = async (account: LiveAccount): Promise<AccountRead> => {
      const settled = new AbortController()
      const signal = AbortSignal.any([
        callSignal,
        settled.signal,
        AbortSignal.timeout(ACCOUNT_DEADLINE_MS),
      ])
      let session: Awaited<ReturnType<typeof openLiveAccountSession>> | undefined
      try {
        session = await opening(async () => {
          const resolved = await waitWithAbort(
            resolveListedLiveAccount(owner, userId, account, signal),
            signal
          )
          return waitWithAbort(
            openLiveAccountSession({ owner, userId, resolved, policies, signal, pool }),
            signal
          )
        })
        const bound = boundOf(account)
        const page = await session.activity({
          start: window.start,
          end: bound.end,
          limit: streamItems,
          scopes: account.scopes,
          signal,
        })
        const events = page.streams.flatMap((stream) => stream.events)
        const candidates = events.map((event) =>
          candidateFor(event.document, account, referenceOwner)
        )
        const verification = await verifyCandidates(session, candidates)
        const permitted = new Set<LiveCandidate>(verification.permitted)
        const allowed = new Map<NativeActivityEvent, string>()
        events.forEach((event, index) => {
          const candidate = candidates[index]
          if (candidate && permitted.has(candidate)) allowed.set(event, candidate.documentId)
        })
        return {
          account,
          ok: true,
          partial: Boolean(page.partial || verification.unverified || session.servicePartial),
          message: page.message,
          streams: page.streams.map((stream) => ({
            more: stream.more,
            scannedTo: stream.scannedTo,
            entries: stream.events.flatMap((event): Entry[] => {
              const documentId = allowed.get(event)
              return documentId ? [{ at: event.at, key: entryKey(event), event, documentId }] : []
            }),
          })),
        }
      } catch (error) {
        input.signal?.throwIfAborted()
        if (!(error instanceof NativeSearchError))
          logger.warn('Activity listing failed for an account', {
            provider: account.provider,
            error: error instanceof Error ? error.message : String(error),
          })
        return {
          account,
          ok: false,
          error:
            error instanceof NativeSearchError
              ? error
              : signal.aborted
                ? new NativeSearchError('timeout', 'This source did not answer in time. Try again.')
                : new NativeSearchError(
                    'unavailable',
                    'This source could not be read. Check the connection and try again.'
                  ),
        }
      } finally {
        settled.abort()
        await session?.close()
      }
    }
    let reads: AccountRead[]
    try {
      reads = await Promise.all(selected.map(readAccount))
    } finally {
      pool.destroy()
    }
    input.signal?.throwIfAborted()

    const merged = mergeActivityPage<Entry>(
      reads.map(
        (read): AccountActivity<Entry> =>
          read.ok
            ? {
                accountId: read.account.id,
                bound: boundOf(read.account),
                read: true,
                streams: read.streams,
              }
            : { accountId: read.account.id, bound: boundOf(read.account), read: false }
      ),
      window,
      topK
    )
    const registry = input.resultSecretRegistry
    const byId = new Map(selected.map((account) => [account.id, account]))
    const items = merged.entries.flatMap(({ event, documentId, accountId }) => {
      const account = byId.get(accountId)
      if (!account) return []
      const { document } = event
      return [
        {
          documentId,
          timestamp: new Date(event.at).toISOString(),
          source: account.provider,
          accountId,
          action: event.action,
          title: safeContent(document.title, registry),
          url: isKnowledgeSourceUrl(document.url) ? document.url : null,
          ...(document.containerName && document.containerName !== document.title
            ? { container: safeContent(document.containerName, registry) }
            : {}),
          collaborators: event.collaborators.map((name) => safeContent(name, registry)),
          snippet: truncateAtCodePoint(
            safeContent(document.content, registry).trim(),
            SNIPPET_CHARACTERS
          ),
          ...(event.approximateTime ? { approximateTime: true as const } : {}),
        },
      ]
    })
    const stalled = new Set(merged.stalled)
    for (const read of reads) {
      if (!read.ok) {
        statuses.push({
          ...failureStatus(read.account, read.error, organizationId),
          itemCount: 0,
        })
        continue
      }
      const partial = read.partial || stalled.has(read.account.id)
      statuses.push({
        source: read.account.provider,
        accountId: read.account.id,
        displayName: read.account.displayName,
        status: partial ? 'partial' : 'ok',
        ...(stalled.has(read.account.id)
          ? { message: 'More activity at one instant than a page can return; later pages skip it.' }
          : read.partial && read.message
            ? { message: read.message }
            : {}),
        itemCount: items.filter((item) => item.accountId === read.account.id).length,
      })
    }
    const nextCursor = merged.next
      ? writeActivityCursor(
          { v: 1, scope, start: window.start, end: window.end, accounts: merged.next },
          env.BETTER_AUTH_SECRET
        )
      : undefined
    return {
      window: { startDate: window.start, endDate: window.end },
      items,
      truncated: Boolean(nextCursor),
      ...(nextCursor ? { nextCursor } : {}),
      coverage: statuses.some((status) =>
        ['partial', 'reconnect', 'failed'].includes(status.status)
      )
        ? 'partial'
        : 'complete',
      sources: statuses,
    }
  },
})
