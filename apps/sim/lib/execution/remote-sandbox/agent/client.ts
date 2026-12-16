import { createLogger } from '@sim/logger'
import {
  healthzResponseSchema,
  lifetimeResponseSchema,
  type NetworkGateRequest,
  networkGateResponseSchema,
  readProcessEvents,
  SANDBOX_AGENT_ROUTES,
  type SandboxAgentErrorCode,
  sandboxAgentErrorBodySchema,
  sandboxAgentProcessEventsPath,
  sandboxAgentProcessSignalPath,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'

const logger = createLogger('SandboxAgentClient')

/** Bound on one non-streaming agent request; a reachable agent answers far faster. */
const REQUEST_TIMEOUT_MS = 30_000
const MAX_ATTEMPTS = 3
const RETRY_BACKOFF = { baseMs: 200, maxMs: 2_000 }

/**
 * Most bytes read from an agent's JSON reply: errors, health, stat, and lifetime replies are a few
 * hundred bytes, so anything near this is not an agent speaking the protocol.
 */
const MAX_AGENT_JSON_BYTES = 1024 * 1024

/**
 * Bun's additions to fetch's `RequestInit`. `proxy: false` connects directly whatever
 * `HTTP(S)_PROXY` says (Bun applies those variables to every fetch, and `proxy: ''` does not opt
 * out); Node's fetch ignores the field and never reads those variables unless
 * `NODE_USE_ENV_PROXY` is set. A streamed upload must declare half-duplex, which the DOM type
 * omits too.
 */
type AgentFetchInit = RequestInit & { duplex?: 'half'; proxy?: false }

/** The agent answered with an error status: the request was refused or failed there. */
export class SandboxAgentRequestError extends Error {
  /**
   * @param code The protocol error code, or `unknown` when the body was not a protocol error
   *   (a proxy or a crashed agent), in which case nothing is known about what ran.
   */
  constructor(
    readonly status: number,
    readonly code: SandboxAgentErrorCode | 'unknown',
    message: string,
    readonly observedBytes?: number
  ) {
    super(message)
    this.name = 'SandboxAgentRequestError'
  }
}

interface AgentRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  query?: Record<string, string>
  json?: unknown
  body?: BodyInit
  signal?: AbortSignal
  /** Applies {@link REQUEST_TIMEOUT_MS}; streaming reads and uploads opt out. */
  timeout?: boolean
  /**
   * Bounds only the wait for response headers, for a stream whose body may rightly last for
   * hours: an agent that accepts the connection but never answers fails instead of hanging.
   */
  headersTimeoutMs?: number
  /**
   * Retries a request that failed before any response arrived. Only for requests that are safe
   * to repeat: reads, deletes, lifetime extensions, signals, and starts carrying a processKey.
   */
  retry?: boolean
}

/**
 * Reads an agent's JSON reply, refusing one over `maxBytes`: the transport is the pod network, so
 * a reply is never trusted to be as small as the protocol makes it.
 */
function readAgentJson(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal
): Promise<unknown> {
  return readResponseJsonWithLimit(response, { maxBytes, label: 'Sandbox agent response', signal })
}

/**
 * Reads an error reply within `signal`. A streaming request has no total timeout and its header
 * timer has already stopped, so this deadline is all that keeps a half-sent error body from
 * stalling the caller.
 */
async function toRequestError(
  response: Response,
  signal: AbortSignal
): Promise<SandboxAgentRequestError> {
  const parsed = sandboxAgentErrorBodySchema.safeParse(
    await readAgentJson(response, MAX_AGENT_JSON_BYTES, signal).catch(() => null)
  )
  if (!parsed.success) {
    return new SandboxAgentRequestError(
      response.status,
      'unknown',
      `Sandbox agent request failed (${response.status})`
    )
  }
  const { code, message, observedBytes } = parsed.data.error
  return new SandboxAgentRequestError(response.status, code, message, observedBytes)
}

/**
 * One fetch to an agent. Always direct, never through an operator's `HTTP(S)_PROXY`: the agent is
 * a pod IP on the cluster network, and a proxy would carry the bearer token in plain HTTP. A
 * redirect is refused rather than followed, so a reply can never send the token elsewhere.
 */
function fetchAgent(url: string, init: AgentFetchInit): Promise<Response> {
  const direct: AgentFetchInit = { ...init, redirect: 'error', proxy: false }
  // egress-direct: the sandbox agent is an operator-local pod endpoint, not workspace egress
  return fetch(url, direct)
}

/** Authenticated requests to one sandbox's agent. */
export class SandboxAgentClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string
  ) {}

  private url(route: string, query?: Record<string, string>): string {
    const search = query ? `?${new URLSearchParams(query).toString()}` : ''
    return `${this.baseUrl.replace(/\/$/, '')}${route}${search}`
  }

  /** Returns a 2xx response, or throws {@link SandboxAgentRequestError} for an error status. */
  async request(route: string, options: AgentRequestOptions = {}): Promise<Response> {
    const url = this.url(route, options.query)
    const attempts = options.retry ? MAX_ATTEMPTS : 1
    for (let attempt = 1; ; attempt++) {
      const headersDeadline =
        options.headersTimeoutMs === undefined ? undefined : new AbortController()
      const signals = [
        ...(options.signal ? [options.signal] : []),
        ...(options.timeout === false ? [] : [AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        ...(headersDeadline ? [headersDeadline.signal] : []),
      ]
      const init: AgentFetchInit = {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(options.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
        signal: signals.length > 0 ? AbortSignal.any(signals) : undefined,
        ...(options.body instanceof ReadableStream ? { duplex: 'half' } : {}),
      }
      const headersTimer =
        headersDeadline &&
        setTimeout(
          () =>
            headersDeadline.abort(
              new DOMException('The sandbox agent sent no response headers', 'TimeoutError')
            ),
          options.headersTimeoutMs
        )
      let response: Response
      try {
        response = await fetchAgent(url, init)
      } catch (error) {
        options.signal?.throwIfAborted()
        if (attempt >= attempts) throw error
        logger.warn('Sandbox agent request failed before a response; retrying', {
          route,
          attempt,
        })
        await interruptibleSleep(backoffWithJitter(attempt, null, RETRY_BACKOFF), options.signal)
        options.signal?.throwIfAborted()
        continue
      } finally {
        clearTimeout(headersTimer)
      }
      if (response.ok) return response
      const errorBodyDeadline = AbortSignal.timeout(options.headersTimeoutMs ?? REQUEST_TIMEOUT_MS)
      const requestError = await toRequestError(
        response,
        options.signal ? AbortSignal.any([options.signal, errorBodyDeadline]) : errorBodyDeadline
      )
      // Reading the error body swallows a cancellation, which must still surface as one.
      options.signal?.throwIfAborted()
      throw requestError
    }
  }

  /** A JSON reply, refused when it exceeds `maxBytes` (default {@link MAX_AGENT_JSON_BYTES}). */
  async requestJson(
    route: string,
    options: AgentRequestOptions & { maxBytes?: number } = {}
  ): Promise<unknown> {
    const response = await this.request(route, options)
    return readAgentJson(response, options.maxBytes ?? MAX_AGENT_JSON_BYTES)
  }

  /**
   * Asks the agent's `/healthz` once, bounded by `timeoutMs` and `signal`. Resolves null while no
   * agent answers (no connection, or an error status, as from one still starting), true for a
   * compatible agent, and false for an answer that is not one (another protocol version, or
   * something else answering in its place).
   */
  async checkHealth(signal: AbortSignal, timeoutMs: number): Promise<boolean | null> {
    let response: Response
    try {
      response = await fetchAgent(this.url(SANDBOX_AGENT_ROUTES.healthz), {
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      })
    } catch {
      signal.throwIfAborted()
      return null
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return null
    }
    const health = await readAgentJson(response, MAX_AGENT_JSON_BYTES).catch(() => null)
    signal.throwIfAborted()
    return healthzResponseSchema.safeParse(health).success
  }

  /**
   * The milliseconds left on the agent's deadline, by its own clock. Asks for a 1 ms lease, which
   * never shortens a deadline and so changes nothing on a live agent. `signal` bounds every
   * attempt and the backoff between them.
   */
  async remainingLifetimeMs(signal?: AbortSignal): Promise<number> {
    const { remainingMs } = lifetimeResponseSchema.parse(
      await this.requestJson(SANDBOX_AGENT_ROUTES.lifetime, {
        method: 'POST',
        json: { ttlMs: 1 },
        signal,
        retry: true,
      })
    )
    return remainingMs
  }

  /** Asks or drives the agent's network gate once, resolving to whether it is open. */
  async networkGate(
    request: NetworkGateRequest,
    signal: AbortSignal,
    timeoutMs: number
  ): Promise<boolean> {
    const reply = await this.requestJson(SANDBOX_AGENT_ROUTES.networkGate, {
      method: 'POST',
      json: request,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    })
    return networkGateResponseSchema.parse(reply).open
  }

  /**
   * SIGKILLs a process (or tombstones a key the agent has not seen, so a start arriving later
   * runs nothing) and waits for its terminal event, which for a session command means every
   * descendant is gone. Resolves true once that is confirmed, false when it could not be within
   * `signal`. A provider's `stopSessionProcess` calls this with the recorded process id.
   */
  async stopProcess(processKey: string, fromSeq: number, signal: AbortSignal): Promise<boolean> {
    try {
      const stopped = await this.request(sandboxAgentProcessSignalPath(processKey), {
        method: 'POST',
        json: { signal: 'SIGKILL' },
        signal,
        retry: true,
      })
      await stopped.body?.cancel()
      const events = await this.request(sandboxAgentProcessEventsPath(processKey), {
        query: { from: String(fromSeq) },
        signal,
        timeout: false,
      })
      if (!events.body) return false
      // Leaving the loop early cancels the body, so no stream outlives the stop.
      for await (const event of readProcessEvents(events.body)) {
        if (event.type === 'exit' || event.type === 'rejected') return true
      }
      return false
    } catch (error) {
      logger.warn('Could not confirm a sandbox agent process stopped', {
        processKey,
        error: getErrorMessage(error),
      })
      return false
    }
  }
}
