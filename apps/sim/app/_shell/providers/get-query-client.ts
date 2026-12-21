import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { isServer, QueryClient } from '@tanstack/react-query'
import { isApiClientError } from '@/lib/api/client/errors'
import { isDesktopApp } from '@/lib/desktop'

/** Wait before retrying a 429 that names no reset time, such as a provider's rate limit. */
const RATE_LIMIT_RETRY_DELAY_MS = 5_000
/** Longest a rate-limited query waits before its retry: one refill of a route's bucket. */
const MAX_RATE_LIMIT_RETRY_DELAY_MS = 60_000

/**
 * React Query's default backoff, unjittered so queries that failed together retry together (and
 * batched lookups re-batch), except that a 429 waits until the route's bucket refills
 * (the `retryAfter` every internal rate-limited route returns) instead of re-sending a second
 * later into the same empty bucket.
 */
function retryDelay(failureCount: number, error: unknown): number {
  if (!isApiClientError(error) || error.status !== 429) {
    return Math.min(1_000 * 2 ** failureCount, 30_000)
  }
  return backoffWithJitter(
    failureCount + 1,
    rateLimitResetDelayMs(error.body) ?? RATE_LIMIT_RETRY_DELAY_MS,
    { baseMs: 1_000, maxMs: MAX_RATE_LIMIT_RETRY_DELAY_MS }
  )
}

/**
 * How long until a 429's bucket refills, read from either body Sim's routes send: an internal
 * route's `{ retryAfter: <epoch ms> }`, or the v2 envelope's `{ error: { details: { retryAfter:
 * <ISO time> } } }`. `null` when the body names no reset time.
 */
function rateLimitResetDelayMs(body: unknown): number | null {
  if (!isRecordLike(body)) return null
  if (typeof body.retryAfter === 'number') return body.retryAfter - Date.now()
  const details = isRecordLike(body.error) ? body.error.details : undefined
  return isRecordLike(details) && typeof details.retryAfter === 'string'
    ? parseRetryAfter(details.retryAfter, MAX_RATE_LIMIT_RETRY_DELAY_MS)
    : null
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30 * 1000,
        // The desktop app window lives for days, so cross-session changes —
        // an admin upgrading your org/workspace role, a workspace you were
        // auto-added to, seat/entitlement changes — would otherwise stay
        // stale until a manual reload (there is no push channel for them).
        // Refetch stale queries when the app window regains focus: the "user
        // came back after doing something elsewhere" signal, which is exactly
        // this bug class. staleTime still gates it, so rapid focus changes
        // cost nothing. Left off on the web, where tab-switch focus events are
        // frequent and noisy. A query's own `refetchOnWindowFocus` always wins
        // over this default.
        refetchOnWindowFocus: isDesktopApp(),
        /**
         * Query core already defaults retries to 0 on the server and 3 in the browser;
         * only the browser number is ours to change. Stating one value for both would
         * silently opt server prefetches into a retry, and because the layout awaits
         * them that spends a retry backoff of document latency on a read whose failure
         * the client recovers from on its own.
         */
        retry: isServer ? 0 : 1,
        retryDelay,
        retryOnMount: false,
      },
      mutations: {
        retry: false,
      },
    },
  })
}

let browserQueryClient: QueryClient | undefined

/**
 * Returns a QueryClient instance. On the server, creates a new instance per request.
 * On the client, reuses a singleton instance.
 */
export function getQueryClient() {
  if (isServer) {
    return makeQueryClient()
  }
  if (!browserQueryClient) {
    browserQueryClient = makeQueryClient()
  }
  return browserQueryClient
}
