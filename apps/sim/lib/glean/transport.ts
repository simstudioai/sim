import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { findCause } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { createSsrfGuardedFetchWithDispatcher } from '@/lib/core/security/input-validation.server'
import { readSSELines } from '@/lib/core/utils/sse'
import {
  createGleanTransientError,
  GleanTokenFailure,
  GleanUnreadableError,
} from '@/lib/glean/errors'
import { type GleanRequester, pauseGleanRequests, waitForGleanCapacity } from '@/lib/glean/pacing'
import {
  type GleanAccessToken,
  type GleanAudience,
  type GleanTokens,
  gleanTokenFrom,
} from '@/lib/glean/token'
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
  const oversized = findCause(
    error,
    (cause): cause is Error =>
      cause instanceof Error && 'code' in cause && cause.code === 'UND_ERR_RES_EXCEEDED_MAX_SIZE'
  )
  return oversized !== undefined
}

function isReplyTo(id: string | number, data: string): boolean {
  try {
    const message: unknown = JSON.parse(data)
    return isRecordLike(message) && message.id === id && !('method' in message)
  } catch {
    return false
  }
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
    return new Response(await response.arrayBuffer(), { headers })
  }
  if (!contentType.startsWith('text/event-stream') || !response.body) return response

  let reply: string | undefined
  let event: string[] = []
  const endEvent = () => {
    const data = event.join('\n')
    event = []
    if (!isReplyTo(id, data)) return false
    reply = data
    return true
  }
  await readSSELines(response.body, {
    signal,
    onData: (line) => {
      event.push(line)
    },
    onEventEnd: endEvent,
  })
  if (reply === undefined) endEvent()
  signal.throwIfAborted()
  await response.body.cancel().catch(() => {})
  if (reply === undefined) throw new DroppedReplyError('Glean ended the reply early')
  return new Response(reply, { headers })
}

/** Glean did not get to an answer. It says 408 when something behind it took too long. */
const isOutage = (status: number) => status >= 500 || status === 408

function isWorthRetrying(error: unknown): boolean {
  if (
    error instanceof GleanTokenFailure ||
    error instanceof GleanUnreadableError ||
    error instanceof ConnectorSourceError
  ) {
    return false
  }
  const status = error instanceof Error && 'status' in error ? error.status : undefined
  return (
    (typeof status === 'number' && isOutage(status)) ||
    error instanceof DroppedReplyError ||
    (error instanceof Error && error.name === 'TimeoutError') ||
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
 * - {@link GleanTokenFailure} around whatever the token source threw;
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
  audience?: GleanAudience
}): GleanTransport {
  const { tokens, userId, signal: sessionSignal, audience = 'mcp' } = options
  const guarded = createSsrfGuardedFetchWithDispatcher({
    profile: MCP_EGRESS_PROFILE,
    maxResponseSize: MAX_REPLY_BYTES,
  })

  const attempt = async (
    url: URL,
    init: RequestInit,
    request: RpcRequest,
    deadlineAt: number,
    budget: AbortSignal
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
      await waitForGleanCapacity(requester, {
        search: request.search,
        deadlineAt,
        signal: budget,
      })
      // Waiting for a turn is Sim's doing, so it does not count against Glean's time to answer.
      const signal = AbortSignal.any([budget, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)])
      const headers = new Headers(init.headers)
      headers.set('authorization', `Bearer ${token.accessToken}`)
      const response = await guarded.fetch(url.href, { ...init, headers, signal })
      const throttled =
        response.status === 429 ||
        (response.status === 403 && hasRateLimitEvidence(response.headers))
      if (throttled || isOutage(response.status)) {
        const error = await createRetryableHttpError(response)
        if (error.retryAfterMs) await pauseGleanRequests(requester, error.retryAfterMs)
        throw error
      }
      return { response, signal }
    }

    const token = await gleanTokenFrom(tokens.getToken(audience, budget))
    let { response, signal } = await send(token)
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {})
      ;({ response, signal } = await send(
        await gleanTokenFrom(tokens.refreshToken(audience, token.accessToken, budget))
      ))
    }
    if (response.ok) {
      /** Read here, so that one that breaks off is an ordinary failed attempt. */
      if (audience === 'rest') return new Response(await response.arrayBuffer())
      return request.id === undefined ? response : readReply(response, request.id, signal)
    }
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
      if (audience === 'mcp' && init.method === 'GET') return new Response(null, { status: 405 })
      const request = describeRequest(init.body)
      const signal = init.signal ? AbortSignal.any([sessionSignal, init.signal]) : sessionSignal
      try {
        return await retryWithExponentialBackoff(
          (budget, deadlineAt) => attempt(new URL(input), init, request, deadlineAt, budget),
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
