import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { isRecordLike } from '@sim/utils/object'
import { isRetryableNetworkError } from '@/lib/core/errors/retryable-infrastructure'
import { createSsrfGuardedFetchWithDispatcher } from '@/lib/core/security/input-validation.server'
import { readSSEEvents } from '@/lib/core/utils/sse'
import { createGleanTransientError, GleanUnreadableError } from '@/lib/glean/errors'
import { type GleanRequester, pauseGleanRequests, waitForGleanCapacity } from '@/lib/glean/pacing'
import type { GleanAccessToken, GleanTokens } from '@/lib/glean/token'
import {
  createRetryableHttpError,
  getRetryAfterMs,
  hasRateLimitEvidence,
  isRateLimitError,
  isRetryableError,
  retryWithExponentialBackoff,
} from '@/lib/knowledge/documents/utils'
import { MCP_EGRESS_PROFILE } from '@/lib/mcp/domain-check'
import { ConnectorSourceError } from '@/connectors/source-error'

/** The largest file read from Glean. */
export const GLEAN_MAX_FILE_BYTES = 50 * 1024 * 1024
/** A file arrives as base64 inside JSON. */
const MAX_REPLY_BYTES = Math.ceil((GLEAN_MAX_FILE_BYTES * 4) / 3) + 1024 * 1024

const ATTEMPT_TIMEOUT_MS = 60_000
/** Everything one request may take: waiting its turn, every attempt, and the waits between them. */
export const GLEAN_REQUEST_BUDGET_MS = 120_000

/** Carries a token source's error past the retries, which would otherwise judge it as Glean's. */
class TokenFailure extends Error {
  constructor(readonly failure: unknown) {
    super('Glean sign-in failed')
  }
}

/** Glean closed the connection before the reply it owed. */
class DroppedReplyError extends Error {}

interface RpcRequest {
  id?: string | number
  search: boolean
}

function describeRequest(body: unknown): RpcRequest {
  if (typeof body !== 'string') return { search: false }
  const message: unknown = JSON.parse(body)
  if (!isRecordLike(message)) return { search: false }
  const { id, method, params } = message
  return {
    id: typeof id === 'string' || typeof id === 'number' ? id : undefined,
    search: method === 'tools/call' && isRecordLike(params) && params.name === 'search',
  }
}

function isOversized(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && current.code === 'UND_ERR_RES_EXCEEDED_MAX_SIZE') return true
  }
  return false
}

/**
 * Reads the reply to one request to its end and hands it on as plain JSON. The MCP SDK reports a
 * stream that breaks off only to its error callback, leaving the call waiting for its timeout;
 * read here, a broken reply is an ordinary failed attempt.
 */
async function readReply(
  response: Response,
  id: string | number,
  signal: AbortSignal
): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' })
  const sessionId = response.headers.get('mcp-session-id')
  if (sessionId) headers.set('mcp-session-id', sessionId)
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.startsWith('application/json')) {
    return new Response(await response.text(), { headers })
  }
  if (!contentType.startsWith('text/event-stream') || !response.body) return response

  let reply: unknown
  await readSSEEvents(response.body, {
    signal,
    onEvent: (message) => {
      if (!isRecordLike(message) || message.id !== id || 'method' in message) return false
      reply = message
      return true
    },
  })
  signal.throwIfAborted()
  await response.body.cancel().catch(() => {})
  if (reply === undefined) throw new DroppedReplyError('Glean ended the reply early')
  return new Response(JSON.stringify(reply), { headers })
}

function isWorthRetrying(error: unknown): boolean {
  if (
    error instanceof TokenFailure ||
    error instanceof GleanUnreadableError ||
    error instanceof ConnectorSourceError
  ) {
    return false
  }
  const status = error instanceof Error && 'status' in error ? error.status : undefined
  return (
    (typeof status === 'number' && status >= 500) ||
    error instanceof DroppedReplyError ||
    (error instanceof Error && error.name === 'TimeoutError') ||
    isRateLimitError(error) ||
    isRetryableNetworkError(error) ||
    isRetryableError(error)
  )
}

export interface GleanTransport {
  fetch: FetchLike
  close(): Promise<void>
}

/**
 * The only way a request reaches Glean. Each attempt waits its turn, carries the person's current
 * token, and goes to the tenant that issued it and nowhere else. A 401 is answered with one
 * refresh, throttling and outages with retries, and what is left comes out as:
 *
 * - whatever the token source threw, unchanged;
 * - `ConnectorSourceError` with `authorization`, `rate_limit`, `provider_unavailable` or
 *   `request_rejected`;
 * - {@link GleanUnreadableError} for a refused scope or a reply over the size limit.
 *
 * A 404 is returned, because only the MCP client knows whether its session ended.
 */
export function createGleanTransport(options: {
  tokens: GleanTokens
  userId: string
  signal: AbortSignal
}): GleanTransport {
  const { tokens, userId, signal: sessionSignal } = options
  const guarded = createSsrfGuardedFetchWithDispatcher({
    profile: MCP_EGRESS_PROFILE,
    maxResponseSize: MAX_REPLY_BYTES,
  })

  const tokenFrom = async (source: () => Promise<GleanAccessToken>): Promise<GleanAccessToken> => {
    try {
      return await source()
    } catch (error) {
      throw new TokenFailure(error)
    }
  }

  const attempt = async (
    url: URL,
    init: RequestInit,
    request: RpcRequest,
    deadlineAt: number,
    signal: AbortSignal
  ): Promise<Response> => {
    const send = async (token: GleanAccessToken) => {
      if (url.origin !== token.backendOrigin) {
        throw new ConnectorSourceError(
          'The Glean registration changed during this session',
          409,
          'source_unavailable'
        )
      }
      const requester: GleanRequester = { tenant: url.host, userId }
      await waitForGleanCapacity(requester, { search: request.search, deadlineAt, signal })
      const headers = new Headers(init.headers)
      headers.set('authorization', `Bearer ${token.accessToken}`)
      const response = await guarded.fetch(url.href, { ...init, headers, signal })
      if (!response.ok && (response.status === 429 || hasRateLimitEvidence(response.headers))) {
        const error = await createRetryableHttpError(response)
        if (error.retryAfterMs) await pauseGleanRequests(requester, error.retryAfterMs)
        throw error
      }
      return response
    }

    const token = await tokenFrom(() => tokens.getToken('mcp', signal))
    let response = await send(token)
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {})
      response = await send(
        await tokenFrom(() => tokens.refreshToken('mcp', token.accessToken, signal))
      )
    }
    if (response.ok) {
      return request.id === undefined ? response : readReply(response, request.id, signal)
    }
    if (response.status >= 500) throw await createRetryableHttpError(response)
    // Redirects are the SDK's to follow, and it stays on the tenant's origin.
    if (response.status === 404 || response.status < 400) return response
    await response.body?.cancel().catch(() => {})
    if (response.status === 401) {
      throw new ConnectorSourceError('Glean refused the sign-in', 401, 'authorization')
    }
    if (response.status === 403) {
      throw new GleanUnreadableError('missing_scope', "Glean refused the sign-in's scopes (403)")
    }
    throw new ConnectorSourceError(
      `Glean rejected the request (${response.status})`,
      response.status,
      'request_rejected'
    )
  }

  return {
    async fetch(input, init = {}) {
      // Glean's replies come with each POST, so the optional stream of server messages stays shut.
      if (init.method === 'GET') return new Response(null, { status: 405 })
      const request = describeRequest(init.body)
      const signal = init.signal ? AbortSignal.any([sessionSignal, init.signal]) : sessionSignal
      try {
        return await retryWithExponentialBackoff(
          (budgetSignal, deadlineAt) =>
            attempt(
              new URL(input),
              init,
              request,
              deadlineAt,
              AbortSignal.any([budgetSignal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)])
            ),
          {
            maxRetries: 4,
            initialDelayMs: 1_000,
            maxDelayMs: 20_000,
            retryBudgetMs: GLEAN_REQUEST_BUDGET_MS,
            retryCondition: isWorthRetrying,
            signal,
          }
        )
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof TokenFailure) throw error.failure
        if (isOversized(error)) {
          throw new GleanUnreadableError('too_large', 'The reply is over the size limit')
        }
        if (!isWorthRetrying(error)) throw error
        throw createGleanTransientError(
          isRateLimitError(error) ? 'rate_limit' : 'provider_unavailable',
          { retryAfterMs: getRetryAfterMs(error) }
        )
      }
    },
    close: () => guarded.dispatcher.destroy(),
  }
}
