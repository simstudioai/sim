import { mapWithConcurrency } from '@sim/utils/concurrency'
import { compareStrings } from '@sim/utils/string'
import type { LiveAccountSession } from '@/lib/sim-search/live/account-session'
import { NativeSearchError } from '@/lib/sim-search/live/http'
import { LIVE_SEARCH_PROVIDER_IDS } from '@/lib/sim-search/live/provider-catalog'
import { encodeLiveReference } from '@/lib/sim-search/live/reference'
import type { LiveAccount, NativeDocument } from '@/lib/sim-search/live/types'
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

/**
 * Reads a search page's candidates, keeping the reads finished before the search deadline or a
 * transport failure cut the rest short; no new read starts after such a failure. `read` returns
 * `undefined` to exclude a candidate, and `excludes` names the errors that exclude only their own
 * candidate; the first such error is returned as `excluded`, with `answered` telling whether any
 * read returned at all. Any other {@link NativeSearchError} (rate limit, read budget, reconnect) is
 * rethrown, as is any other failure when nothing was read.
 */
export async function readSearchCandidates<T, R>(
  candidates: readonly T[],
  concurrency: number,
  read: (candidate: T) => Promise<R | undefined>,
  excludes: (error: unknown) => boolean = () => false
): Promise<{
  results: R[]
  dropped: boolean
  interrupted: boolean
  answered: boolean
  excluded?: unknown
}> {
  let failure: { error: unknown } | undefined
  let providerError: NativeSearchError | undefined
  let excluded: { error: unknown } | undefined
  let answered = false
  let dropped = false
  const outcomes = await mapWithConcurrency(candidates, concurrency, async (candidate) => {
    if (failure) return undefined
    try {
      const result = await read(candidate)
      answered = true
      if (result === undefined) dropped = true
      return result
    } catch (error) {
      if (excludes(error)) {
        excluded ??= { error }
        dropped = true
      } else {
        failure ??= { error }
        if (error instanceof NativeSearchError) providerError ??= error
      }
      return undefined
    }
  })
  if (providerError) throw providerError
  const results = outcomes.filter((result) => result !== undefined)
  if (failure && !results.length) throw failure.error
  return {
    results,
    dropped,
    interrupted: Boolean(failure),
    answered,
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
        account: account.id,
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
