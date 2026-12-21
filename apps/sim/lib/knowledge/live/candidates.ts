import { mapWithConcurrency } from '@sim/utils/concurrency'
import { interruptibleSleep } from '@sim/utils/helpers'
import { compareStrings } from '@sim/utils/string'
import type { LiveAccountSession } from '@/lib/knowledge/live/account-session'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import type { LiveAccount, NativeDocument } from '@/lib/knowledge/live/types'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/knowledge/search/live-provider-catalog'
import { encodeLiveReference } from '@/lib/knowledge/search/live-reference'
import { projectResolvedSecretModelContent } from '@/executor/utils/resolved-secret-content-projection'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/** Candidates verified at once; each verification is one or more provider requests. */
const VERIFY_CONCURRENCY = 5

/** Provider text as the caller may see it: resolved secrets the run supplied are projected out. */
export function safeContent(content: string, registry?: ResolvedSecretTraceRegistry): string {
  if (!registry) return content
  const projected = projectResolvedSecretModelContent(content, registry)
  if (!projected.safe || typeof projected.value !== 'string')
    throw new Error('Search content projection is unavailable')
  return projected.value
}

interface ReadPass {
  /** What stopped the pass before every candidate was read. */
  failure?: { error: unknown }
  providerError?: NativeSearchError
}

/**
 * Reads a search page's candidates, keeping the reads finished before the search deadline or a
 * transport failure cut the rest short; no new read starts after such a failure. `read` returns
 * `undefined` to exclude a candidate, and `excludes` names the errors that exclude only their own
 * candidate; the first such error is returned as `excluded`. Any other {@link NativeSearchError} (rate limit, read budget, reconnect) is
 * rethrown, as is any other failure when nothing was read.
 *
 * With `resume`, for providers that cap requests per second, a rate limit instead pauses the reads
 * once and continues the unfinished ones one at a time. If the provider still refuses, the reads it
 * allowed are kept as interrupted, and the rate limit is rethrown only when there are none.
 */
export async function readSearchCandidates<T, R>(
  candidates: readonly T[],
  concurrency: number,
  read: (candidate: T) => Promise<R | undefined>,
  excludes: (error: unknown) => boolean = () => false,
  resume?: { pauseMs: number; signal?: AbortSignal }
): Promise<{
  results: R[]
  dropped: boolean
  interrupted: boolean
  excluded?: unknown
}> {
  let excluded: { error: unknown } | undefined
  let dropped = false
  const outcomes = candidates.map((): R | undefined => undefined)
  const unfinished = new Set(candidates.keys())
  /** One pass over the unfinished candidates, which starts no new read after a failure. */
  const readUnfinished = async (limit: number): Promise<ReadPass> => {
    let failure: { error: unknown } | undefined
    let providerError: NativeSearchError | undefined
    await mapWithConcurrency([...unfinished], limit, async (index) => {
      if (failure) return
      try {
        const result = await read(candidates[index])
        if (result === undefined) dropped = true
        outcomes[index] = result
      } catch (error) {
        if (!excludes(error)) {
          failure ??= { error }
          if (error instanceof NativeSearchError) providerError ??= error
          return
        }
        excluded ??= { error }
        dropped = true
      }
      unfinished.delete(index)
    })
    return { failure, providerError }
  }
  let pass = await readUnfinished(concurrency)
  const limited = pass.providerError
  if (resume && limited?.status === 'rate_limited' && pass.failure?.error === limited) {
    await interruptibleSleep(resume.pauseMs, resume.signal)
    if (!resume.signal?.aborted) pass = await readUnfinished(1)
  }
  const { failure, providerError } = pass
  if (providerError && !(resume && providerError.status === 'rate_limited')) throw providerError
  const results = outcomes.filter((result) => result !== undefined)
  if (failure && !results.length) throw failure.error
  return {
    results,
    dropped,
    interrupted: Boolean(failure),
    ...(excluded ? { excluded: excluded.error } : {}),
  }
}

/** A provider result with the ID that locates it within its account. */
export interface LiveCandidate {
  document: NativeDocument
  documentId: string
}

/** A provider result with its document ID: a reference bound to this account and `owner`. */
export function candidateFor(
  document: NativeDocument,
  account: LiveAccount,
  owner: string
): LiveCandidate {
  return {
    document,
    documentId: encodeLiveReference(
      {
        account: document.accountId ?? account.id,
        provider: account.provider,
        id: document.id,
        ...(document.container ? { container: document.container } : {}),
        ...(document.kind ? { kind: document.kind } : {}),
        ...(document.revision ? { revision: document.revision } : {}),
        ...(document.connectionBinding ? { connectionBinding: document.connectionBinding } : {}),
        ...(document.threadId ? { threadId: document.threadId } : {}),
      },
      owner
    ),
  }
}

/**
 * Verifies candidates in rank order. A revoked grant fails the whole account; any other
 * verification failure only omits that candidate, and is reported as incomplete coverage.
 */
export async function verifyCandidates(
  session: LiveAccountSession,
  candidates: LiveCandidate[],
  onVerified?: (candidate: LiveCandidate, permitted: boolean) => void
) {
  const outcomes = await mapWithConcurrency(candidates, VERIFY_CONCURRENCY, async (candidate) => {
    const outcome = await session.verify(candidate.document).then(
      (permitted) => (permitted ? ('permitted' as const) : ('denied' as const)),
      (error: unknown) => {
        if (error instanceof NativeSearchError && error.status === 'reconnect') throw error
        return error instanceof NativeSearchError && error.status === 'rate_limited'
          ? ('rate_limited' as const)
          : ('unverified' as const)
      }
    )
    onVerified?.(candidate, outcome === 'permitted')
    return outcome
  })
  return {
    permitted: candidates.filter((_, index) => outcomes[index] === 'permitted'),
    unverified: outcomes.some((outcome) => outcome === 'unverified' || outcome === 'rate_limited'),
    /** Candidates whose check could not finish, neither permitted nor denied. */
    unresolved: new Set(
      candidates.filter(
        (_, index) => outcomes[index] === 'unverified' || outcomes[index] === 'rate_limited'
      )
    ),
    rateLimited: outcomes.includes('rate_limited'),
  }
}

/** Stable account order so equal-rank results from different accounts always merge the same way. */
export function compareAccounts(left: LiveAccount, right: LiveAccount): number {
  return (
    LIVE_SEARCH_PROVIDER_IDS.indexOf(left.provider) -
      LIVE_SEARCH_PROVIDER_IDS.indexOf(right.provider) ||
    compareStrings(left.displayName, right.displayName) ||
    compareStrings(left.id, right.id)
  )
}
