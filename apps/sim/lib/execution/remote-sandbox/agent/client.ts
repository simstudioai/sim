import { createLogger } from '@sim/logger'
import {
  type SandboxAgentErrorCode,
  sandboxAgentErrorBodySchema,
} from '@sim/sandbox-agent-protocol'
import { sleep } from '@sim/utils/helpers'
import { backoffWithJitter } from '@sim/utils/retry'

const logger = createLogger('SandboxAgentClient')

/** Bound on one non-streaming agent request; a reachable agent answers far faster. */
const REQUEST_TIMEOUT_MS = 30_000
const MAX_ATTEMPTS = 3
const RETRY_BACKOFF = { baseMs: 200, maxMs: 2_000 }

/** The agent answered with a protocol error: the request was refused, so nothing it named ran. */
export class SandboxAgentRequestError extends Error {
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

export interface AgentRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  query?: Record<string, string>
  json?: unknown
  body?: BodyInit
  signal?: AbortSignal
  /** Applies {@link REQUEST_TIMEOUT_MS}; streaming reads and uploads opt out. */
  timeout?: boolean
  /**
   * Retries a request that failed before any response arrived. Only for requests that are safe
   * to repeat: reads, deletes, lifetime extensions, signals, and starts carrying a processKey.
   */
  retry?: boolean
}

async function toRequestError(response: Response): Promise<SandboxAgentRequestError> {
  const parsed = sandboxAgentErrorBodySchema.safeParse(await response.json().catch(() => null))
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

/** Authenticated requests to one sandbox's agent. */
export class SandboxAgentClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string
  ) {}

  /** Returns a 2xx response, or throws {@link SandboxAgentRequestError} for a protocol error. */
  async request(route: string, options: AgentRequestOptions = {}): Promise<Response> {
    const query = options.query ? `?${new URLSearchParams(options.query).toString()}` : ''
    const url = `${this.baseUrl.replace(/\/$/, '')}${route}${query}`
    const attempts = options.retry ? MAX_ATTEMPTS : 1
    for (let attempt = 1; ; attempt++) {
      const signals = [
        ...(options.signal ? [options.signal] : []),
        ...(options.timeout === false ? [] : [AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      ]
      /** A streamed upload must declare half-duplex, which the DOM `RequestInit` type omits. */
      const init: RequestInit & { duplex?: 'half' } = {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(options.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
        signal: signals.length > 0 ? AbortSignal.any(signals) : undefined,
        ...(options.body instanceof ReadableStream ? { duplex: 'half' } : {}),
      }
      let response: Response
      try {
        // egress-direct: the sandbox agent is an operator-local pod endpoint, never a workspace egress target
        response = await fetch(url, init)
      } catch (error) {
        options.signal?.throwIfAborted()
        if (attempt >= attempts) throw error
        logger.warn('Sandbox agent request failed before a response; retrying', {
          route,
          attempt,
        })
        await sleep(backoffWithJitter(attempt, null, RETRY_BACKOFF))
        continue
      }
      if (response.ok) return response
      throw await toRequestError(response)
    }
  }

  /** Requests JSON and returns the parsed body. */
  async requestJson(route: string, options: AgentRequestOptions = {}): Promise<unknown> {
    const response = await this.request(route, options)
    return response.json()
  }
}
