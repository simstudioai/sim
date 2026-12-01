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
  type ActivityStopReason,
  mergeActivityPage,
  readActivityCursor,
  writeActivityCursor,
} from '@/lib/sim-search/live/activity-page'
import { liveIntegrationsUrl } from '@/lib/sim-search/live/application'
import {
  candidateFor,
  compareAccounts,
  safeContent,
  verifyCandidates,
} from '@/lib/sim-search/live/candidates'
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
/**
 * Search request budgets one account's session gets. A Confluence account reads up to four
 * sites, each with two listings, a profile and up to ten version histories, so the budget of a
 * single search would cut it short.
 */
const ACTIVITY_SESSION_SEARCHES = 3
/** Raw items each provider listing reads per page; at least a page's worth of entries. */
const MIN_STREAM_ITEMS = 20

/** One activity page request: the caller's organization, the window and the page to read. */
export interface ListMyActivityInput {
  organizationId: string
  startDate?: string
  endDate?: string
  source?: LiveSearchProvider
  topK?: number
  cursor?: string
  signal?: AbortSignal
  resultSecretRegistry?: ResolvedSecretTraceRegistry
  /**
   * Admits the provider reads a page is about to make, one per account, before it makes them; a
   * surface with a per-call budget rejects by throwing.
   */
  admitReads?: (accounts: number) => Promise<void>
}

/** Whether `list_my_activity` is rolled out to this organization (the `my-activity` flag). */
export function isMyActivityEnabled(organizationId: string): Promise<boolean> {
  return isFeatureEnabled('my-activity', { orgId: organizationId })
}

/** What a source's status says when its listing stopped before reading all its activity. */
const STOP_MESSAGES: Record<ActivityStopReason, string> = {
  unreachable:
    'This source returned more recent items than one page can move past, so its older activity in the window was not read. Narrow the dates to read it.',
  crowded:
    'This source has more activity at one instant than a page can return, so its older activity in the window was not read.',
  no_progress:
    'This source could not move past items it already returned, so its older activity in the window was not read. Narrow the dates to read it.',
  failed_again: 'It failed again on retry, so its remaining activity was not read.',
  not_retried:
    'The listing ended before it could be retried, so its remaining activity was not read.',
}

/** Why the uncovered sources are named, and how to include them. */
const UNSUPPORTED_MESSAGE =
  'This listing does not cover these connected sources, so it says nothing about your work there. Search them with involving "me" and the same dates to include them.'

const INVALID_CURSOR_MESSAGE =
  'Invalid cursor. Continue with the same startDate, endDate and source, or start again without a cursor.'

/** The window a first page reads: the requested bounds, defaulted and clamped to now. */
function resolveWindow(input: { startDate?: string; endDate?: string }, now: number) {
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
export function connectHint(provider: LiveSearchProvider, organizationId: string) {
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
    JSON.stringify([
      event.action,
      event.document.container,
      event.document.dedupeKey ?? event.document.id,
    ])
  ).slice(0, 16)
}

/** One account's page: what it read for the merge, or why it could not be read. */
type AccountRead = AccountActivity<Entry> &
  ({ read: true; partial: boolean; message?: string } | { read: false; error: NativeSearchError })

type SourceStatus = LiveSourceStatus & { itemCount: number }

function accountStatus(account: LiveAccount, status: Omit<SourceStatus, 'source'>): SourceStatus {
  return {
    source: account.provider,
    accountId: account.id,
    displayName: account.displayName,
    ...status,
  }
}

function failureStatus(
  account: LiveAccount,
  error: NativeSearchError,
  organizationId: string
): SourceStatus {
  if (error.status === 'reconnect')
    return accountStatus(account, {
      status: 'reconnect',
      message: error.message,
      connect: connectHint(account.provider, organizationId),
      itemCount: 0,
    })
  return accountStatus(account, {
    status: 'failed',
    reason: error.status,
    message: error.message,
    ...(error.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: error.retryAfterSeconds }),
    itemCount: 0,
  })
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
    const { organizationId } = input
    const [, , enabled] = await Promise.all([
      /** Live provider results carry no stored provenance; they are projected through `safeContent`. */
      admitContent(principal, []),
      requireOrganizationSearchAvailable(organizationId),
      isMyActivityEnabled(organizationId),
    ])
    if (!enabled)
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
      /** Later pages continue the accounts their cursor names, so only the first reports the rest. */
      cursor ? undefined : listOrganizationSearchApprovals(organizationId),
    ])
    const accounts = connected
      .filter((account) => !parsed.source || account.provider === parsed.source)
      .sort(compareAccounts)
    const readable = (account: LiveAccount) =>
      supportsActivity(account.provider) &&
      account.type !== 'managed_mcp' &&
      account.type !== 'admin_source'
    const eligible = accounts.filter(readable)
    const selected = cursor
      ? eligible.filter((account) => cursor.accounts[account.id])
      : eligible.slice(0, MAX_ACTIVITY_ACCOUNTS)
    const statuses: SourceStatus[] = approvals
      ? [
          ...LIVE_SEARCH_PROVIDER_IDS.filter(
            (provider) =>
              (!parsed.source || provider === parsed.source) &&
              supportsActivity(provider) &&
              approvals.get(provider) === true &&
              !accounts.some((account) => account.provider === provider)
          ).map(
            (provider): SourceStatus => ({
              source: provider,
              status: 'not_connected',
              message: `Connect your ${provider} account to include it.`,
              connect: connectHint(provider, organizationId),
              itemCount: 0,
            })
          ),
        ]
      : []
    /**
     * Connected sources the listing does not cover, named once: one status each would repeat
     * the same sentence for every such source on every page.
     */
    const unsupportedSources = approvals
      ? [
          ...new Set([
            ...accounts.filter((account) => !readable(account)).map(({ provider }) => provider),
            ...(parsed.source && !supportsActivity(parsed.source) ? [parsed.source] : []),
          ]),
        ]
      : []
    /** An account a cursor continues that is no longer connected leaves its activity unread. */
    for (const [accountId, bound] of Object.entries(cursor?.accounts ?? {})) {
      const source = LIVE_SEARCH_PROVIDER_IDS.find((provider) => provider === bound.source)
      if (source && !eligible.some((account) => account.id === accountId))
        statuses.push({
          source,
          accountId,
          status: 'failed',
          reason: 'unavailable',
          message: 'This account is no longer connected; its remaining activity was not read.',
          itemCount: 0,
        })
    }
    /** Every page reports the accounts no page reads, so its coverage never reads complete. */
    for (const account of eligible.slice(MAX_ACTIVITY_ACCOUNTS))
      statuses.push(
        accountStatus(account, {
          status: 'failed',
          reason: 'unavailable',
          message: `One call reads at most ${MAX_ACTIVITY_ACCOUNTS} accounts. Pass source to read this one.`,
          itemCount: 0,
        })
      )
    /** The window's end is exclusive; a continuation's bound is the inclusive instant it resumes at. */
    await input.admitReads?.(selected.length)
    const boundOf = (account: LiveAccount): ActivityBound =>
      cursor?.accounts[account.id] ?? {
        end: new Date(Date.parse(window.end) - 1).toISOString(),
        seen: [],
      }

    const deadline = AbortSignal.timeout(ACTIVITY_DEADLINE_MS)
    const callSignal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline
    const opening = createConcurrencyLimit(ACCOUNT_OPEN_CONCURRENCY)
    const pool = createPinnedConnectionPool()
    const streamItems = Math.max(MIN_STREAM_ITEMS, topK)
    const readAccount = async (account: LiveAccount): Promise<AccountRead> => {
      const settled = new AbortController()
      /** Aborts at the account's own deadline, which starts once it gets a slot to open. */
      const deadline = new AbortController()
      const signal = AbortSignal.any([callSignal, settled.signal, deadline.signal])
      let session: Awaited<ReturnType<typeof openLiveAccountSession>> | undefined
      try {
        session = await opening(async () => {
          const expiry = AbortSignal.timeout(ACCOUNT_DEADLINE_MS)
          expiry.addEventListener('abort', () => deadline.abort(expiry.reason), {
            once: true,
            signal: settled.signal,
          })
          const resolved = await waitWithAbort(
            resolveListedLiveAccount(owner, userId, account, signal),
            signal
          )
          return waitWithAbort(
            openLiveAccountSession({
              owner,
              userId,
              resolved,
              policies,
              signal,
              pool,
              searches: ACTIVITY_SESSION_SEARCHES,
            }),
            signal
          )
        })
        const bound = boundOf(account)
        const page = await session.activity({
          start: window.start,
          end: bound.end,
          windowEnd: window.end,
          limit: streamItems,
          scopes: account.scopes,
          signal,
        })
        const events = page.streams.flatMap((stream) => stream.events)
        const candidates = events.map((event) =>
          candidateFor(event.document, account, referenceOwner)
        )
        const verification = await verifyCandidates(session, candidates)
        const permitted = new Set(verification.permitted)
        const documentIds = new Map(
          candidates.flatMap((candidate, index) => {
            const event = events[index]
            return event && permitted.has(candidate) ? [[event, candidate.documentId] as const] : []
          })
        )
        return {
          accountId: account.id,
          bound,
          read: true,
          partial: Boolean(page.partial || verification.unverified || session.servicePartial),
          message: page.message,
          streams: page.streams.map((stream) => ({
            more: stream.more,
            scannedTo: stream.scannedTo,
            entries: stream.events.flatMap((event): Entry[] => {
              const documentId = documentIds.get(event)
              return documentId ? [{ at: event.at, key: entryKey(event), event, documentId }] : []
            }),
          })),
        }
      } catch (error) {
        input.signal?.throwIfAborted()
        if (!(error instanceof NativeSearchError))
          logger.warn('Activity listing failed for an account', {
            provider: account.provider,
            error: 'unexpected_error',
          })
        return {
          accountId: account.id,
          bound: boundOf(account),
          read: false,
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

    const merged = mergeActivityPage<Entry>(reads, window, topK)
    const registry = input.resultSecretRegistry
    const byId = new Map(selected.map((account) => [account.id, account]))
    const itemCounts = new Map<string, number>()
    const items = merged.entries.flatMap(({ event, documentId, accountId }) => {
      const account = byId.get(accountId)
      if (!account) return []
      itemCounts.set(accountId, (itemCounts.get(accountId) ?? 0) + 1)
      const { document } = event
      return [
        {
          documentId,
          timestamp: new Date(event.at).toISOString(),
          source: account.provider,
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
        },
      ]
    })
    const stopped = new Map(merged.stopped.map(({ accountId, reason }) => [accountId, reason]))
    for (const read of reads) {
      const account = byId.get(read.accountId)
      if (!account) continue
      if (!read.read) {
        const failure = failureStatus(account, read.error, organizationId)
        const reason = stopped.get(account.id)
        statuses.push(
          reason
            ? { ...failure, message: `${read.error.message} ${STOP_MESSAGES[reason]}` }
            : failure
        )
        continue
      }
      const reason = stopped.get(account.id)
      statuses.push(
        accountStatus(account, {
          status: read.partial || reason ? 'partial' : 'ok',
          ...(reason
            ? { message: STOP_MESSAGES[reason] }
            : read.partial && read.message
              ? { message: read.message }
              : {}),
          itemCount: itemCounts.get(account.id) ?? 0,
        })
      )
    }
    const nextCursor = merged.next
      ? writeActivityCursor(
          {
            v: 1,
            scope,
            start: window.start,
            end: window.end,
            accounts: Object.fromEntries(
              Object.entries(merged.next).map(([accountId, bound]) => [
                accountId,
                { ...bound, source: byId.get(accountId)?.provider ?? bound.source },
              ])
            ),
          },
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
      ...(unsupportedSources.length
        ? {
            unsupported: {
              sources: unsupportedSources,
              message: UNSUPPORTED_MESSAGE,
            },
          }
        : {}),
    }
  },
})
