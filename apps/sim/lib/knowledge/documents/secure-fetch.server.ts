import { scopedOutboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  type SecureFetchOptions,
  type SecureFetchResponse,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import {
  createRetryableHttpError,
  isRetryableError,
  type RetryOptions,
  retryWithExponentialBackoff,
} from '@/lib/knowledge/documents/utils'

/**
 * How much of a response body an attempt reads before returning it. Covers a provider's JSON pages;
 * the rest of a larger body streams to the caller, so a file download is never held whole.
 */
const DEFAULT_READ_AHEAD_BYTES = 8 * 1024 * 1024

/**
 * Reads `body` inside the attempt that requested it, so a connection dropped partway through throws
 * where it can still be retried instead of in the caller. A body past `maxBytes` is returned with
 * the rest still unread, or wholly unread when its declared length already says so, and a drop in
 * what is unread is the caller's to handle. So is an error no retry fixes, such as a body over the
 * caller's size cap: it is raised where the caller reads, which is where a connector turns it into
 * a skipped file.
 */
async function readAhead(
  body: ReadableStream<Uint8Array>,
  headers: { get(name: string): string | null },
  {
    maxBytes = DEFAULT_READ_AHEAD_BYTES,
    isRetryable = isRetryableError,
  }: { maxBytes?: number; isRetryable?: RetryOptions['retryCondition'] }
): Promise<ReadableStream<Uint8Array>> {
  if (Number(headers.get('content-length')) > maxBytes) return body

  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  let done = false
  try {
    while (!done && bytes < maxBytes) {
      const result = await reader.read()
      done = result.done
      if (result.value) {
        chunks.push(result.value)
        bytes += result.value.byteLength
      }
    }
  } catch (error) {
    if (isRetryable(error)) throw error
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = chunks.shift() ?? (done ? undefined : (await reader.read()).value)
      if (chunk) controller.enqueue(chunk)
      else controller.close()
    },
    cancel: (reason) => reader.cancel(reason),
  })
}

function eitherSignal(
  first: AbortSignal | null | undefined,
  second: AbortSignal | undefined
): AbortSignal | undefined {
  return first && second ? AbortSignal.any([first, second]) : (first ?? second)
}

export interface SecureFetchRetryOptions extends RetryOptions {
  timeout?: number
  maxResponseBytes?: number
  /** Lower this for a caller that stops reading early, so no attempt waits for more than it needs. */
  readAheadBytes?: number
}

/**
 * SSRF-safe counterpart to {@link fetchWithRetry} for connector requests to
 * user-controlled hosts. Every attempt re-runs {@link secureFetchWithValidation}
 * (DNS resolution, private/loopback/reserved-IP rejection, IP-pinned connection,
 * redirect re-validation); retry/backoff semantics mirror {@link fetchWithRetry}.
 *
 * Lives in a `.server.ts` module because it pulls in Node-only `dns/promises`
 * via {@link secureFetchWithValidation}; importing it from the shared
 * `documents/utils` barrel would drag that into client bundles.
 */
export async function secureFetchWithRetry(
  url: string,
  options: SecureFetchOptions,
  retryOptions: SecureFetchRetryOptions = {}
): Promise<SecureFetchResponse> {
  const { timeout, maxResponseBytes, readAheadBytes, ...backoff } = retryOptions
  const retry = { ...backoff, signal: eitherSignal(options.signal, backoff.signal) }
  return retryWithExponentialBackoff(async (signal) => {
    const response = await secureFetchWithValidation(
      url,
      {
        ...options,
        signal,
        ...(timeout !== undefined ? { timeout } : {}),
        ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
      },
      'url'
    )

    /**
     * Headers are passed to `isRetryableError` so a rate-limit 403 is
     * distinguishable from an authorization denial, and are carried onto the
     * thrown error because `retryWithExponentialBackoff` re-evaluates the retry
     * condition against it. `resolveRetryDelayMs` prefers `Retry-After` and
     * falls back to the epoch-seconds reset header that X (and GitHub's primary
     * limit) use instead.
     */
    if (!response.ok && isRetryableError({ status: response.status, headers: response.headers })) {
      throw await createRetryableHttpError(response)
    }
    if (!response.ok || !response.body) return response

    const buffered = new Response(
      await readAhead(response.body, response.headers, {
        maxBytes: readAheadBytes,
        isRetryable: retry.retryCondition,
      })
    )
    /** Read once and kept, so a caller can read the body more than once, as from the original. */
    let bytes: Promise<ArrayBuffer> | undefined
    const readBytes = () => (bytes ??= buffered.arrayBuffer())
    const readText = async () => Buffer.from(await readBytes()).toString('utf-8')
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      body: buffered.body,
      text: readText,
      json: async () => JSON.parse(await readText()),
      arrayBuffer: readBytes,
    }
  }, retry)
}

const DEFAULT_FETCH_RETRY_BUDGET_MS = 150_000

/**
 * Bounds requests and response bodies within one retry budget.
 */
export async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  retryOptions: RetryOptions = {}
): Promise<Response> {
  return retryWithExponentialBackoff(
    async (signal, deadlineAt) => {
      /** The fetch deadline stays active while callers consume the returned response body. */
      const requestSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.max(0, Math.ceil(deadlineAt - Date.now()))),
      ])
      const init = { ...options, signal: requestSignal }
      const response = retryOptions.fetcher
        ? await retryOptions.fetcher(url, init, scopedOutboundFetch)
        : await scopedOutboundFetch(url, init)

      if (
        !response.ok &&
        isRetryableError({ status: response.status, headers: response.headers })
      ) {
        throw await createRetryableHttpError(response)
      }
      if (!response.ok || !response.body) return response

      const buffered = new Response(
        await readAhead(response.body, response.headers, {
          isRetryable: retryOptions.retryCondition,
        }),
        response
      )
      Object.defineProperty(buffered, 'url', { value: response.url })
      Object.defineProperty(buffered, 'redirected', { value: response.redirected })
      return buffered
    },
    {
      ...retryOptions,
      retryBudgetMs: retryOptions.retryBudgetMs ?? DEFAULT_FETCH_RETRY_BUDGET_MS,
      maxRetryAfterMs:
        retryOptions.maxRetryAfterMs ??
        retryOptions.retryBudgetMs ??
        retryOptions.maxDelayMs ??
        30_000,
      signal: eitherSignal(options.signal, retryOptions.signal),
    }
  )
}
