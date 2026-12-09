import { createLogger } from '@sim/logger'
import packageJson from '@sim/sandbox-agent/package.json'
import {
  fileStatResponseSchema,
  type HealthzResponse,
  lifetimeRequestSchema,
  listFilesQuerySchema,
  NDJSON_CONTENT_TYPE,
  networkGateRequestSchema,
  pathQuerySchema,
  readFileQuerySchema,
  SANDBOX_AGENT_FILE_SIZE_HEADER,
  SANDBOX_AGENT_PROTOCOL_VERSION,
  SANDBOX_AGENT_ROUTES,
  type SandboxAgentErrorBody,
  type SandboxAgentErrorCode,
  sandboxAgentProcessKeySchema,
  signalProcessRequestSchema,
  startProcessRequestSchema,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import type { z } from 'zod'
import { isAuthorized } from '@/auth'
import { processEventStream } from '@/event-stream'
import type { FileWorker } from '@/file-worker'
import { FileOperationError } from '@/files'
import type { Lifetime } from '@/lifetime'
import type { NetworkGate } from '@/network-gate'
import type { ProcessRecord, ProcessTable } from '@/processes'

const logger = createLogger('SandboxAgentServer')

/** Version reported by `/healthz`: this package's version. */
export const SANDBOX_AGENT_VERSION = packageJson.version

/** Largest JSON request body the agent reads. */
const MAX_JSON_BODY_BYTES = 1024 * 1024

/**
 * Largest file upload. Bun refuses bigger bodies before the handler runs; sandbox disk is
 * bounded far below this by the pod's ephemeral-storage limit.
 */
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024 * 1024

/**
 * Seconds a connection may sit with no traffic, including one that never finishes its headers
 * (Bun exposes no separate header timeout). Event streams heartbeat well inside it.
 */
const IDLE_TIMEOUT_SECONDS = 30

/**
 * Requests in flight before new ones are refused with 503, checked before authentication so an
 * unauthenticated flood from inside the sandbox cannot pile up handlers. Bun has no
 * connection cap; idle sockets are bounded by {@link IDLE_TIMEOUT_SECONDS} instead.
 */
const MAX_PENDING_REQUESTS = 256

const STATUS_BY_CODE: Record<SandboxAgentErrorCode, number> = {
  unauthorized: 401,
  invalid_request: 400,
  invalid_path: 400,
  not_found: 404,
  not_a_file: 400,
  not_a_directory: 400,
  permission_denied: 403,
  too_large: 413,
  process_key_conflict: 409,
  too_many_processes: 429,
  method_not_allowed: 405,
  network_gate_closed: 409,
  overloaded: 503,
  internal: 500,
}

export interface AgentServerDependencies {
  tokenSha256: Buffer
  host: string
  port: number
  /** Every file route's operations: the unprivileged file worker, as the sandbox user. */
  files: Pick<FileWorker, 'stat' | 'list' | 'remove' | 'read' | 'write'>
  processes: ProcessTable
  lifetime: Lifetime
  networkGate: NetworkGate
}

class RequestError extends Error {
  constructor(
    readonly code: SandboxAgentErrorCode,
    message: string,
    readonly observedBytes?: number
  ) {
    super(message)
    this.name = 'RequestError'
  }
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status })
}

function errorResponse(code: SandboxAgentErrorCode, message: string, observedBytes?: number) {
  const body: SandboxAgentErrorBody = {
    error: { code, message, ...(observedBytes !== undefined ? { observedBytes } : {}) },
  }
  const response = json(body, STATUS_BY_CODE[code])
  if (code === 'unauthorized') response.headers.set('WWW-Authenticate', 'Bearer')
  return response
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw new RequestError(
      issue?.path.includes('path') || issue?.path.includes('cwd')
        ? 'invalid_path'
        : 'invalid_request',
      issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid request'
    )
  }
  return result.data
}

function queryOf(url: URL): Record<string, string> {
  return Object.fromEntries(url.searchParams.entries())
}

async function readJson(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_JSON_BODY_BYTES) throw new RequestError('too_large', 'JSON body is too large')
  // Counted while reading: a chunked body declares no length, and must not be buffered whole.
  const chunks: Uint8Array[] = []
  let received = 0
  const reader = request.body?.getReader()
  while (reader) {
    const { value, done } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > MAX_JSON_BODY_BYTES) {
      await reader.cancel()
      throw new RequestError('too_large', 'JSON body is too large')
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError('invalid_request', 'Body is not valid JSON')
  }
}

function eventStream(record: ProcessRecord, from: number): Response {
  return new Response(processEventStream(record, from), {
    headers: { 'Content-Type': NDJSON_CONTENT_TYPE },
  })
}

/** A percent-decoded path segment; malformed escapes are the client's error, not the agent's. */
function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new RequestError('invalid_request', 'Path segment is not valid percent-encoding')
  }
}

function parseSeq(value: string | null): number {
  if (value === null) return 0
  const seq = Number(value)
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new RequestError('invalid_request', 'from must be a non-negative integer')
  }
  return seq
}

async function route(request: Request, url: URL, deps: AgentServerDependencies) {
  const { pathname } = url
  const method = request.method

  if (pathname === SANDBOX_AGENT_ROUTES.networkGate) {
    if (method !== 'POST') throw new RequestError('method_not_allowed', 'Use POST')
    return json(
      await deps.networkGate.handle(parse(networkGateRequestSchema, await readJson(request)))
    )
  }
  if (!deps.networkGate.isOpen) {
    throw new RequestError(
      'network_gate_closed',
      'The sandbox runs nothing until its NetworkPolicy is seen to be enforced'
    )
  }

  if (pathname === SANDBOX_AGENT_ROUTES.processes) {
    if (method !== 'POST') throw new RequestError('method_not_allowed', 'Use POST')
    const start = parse(startProcessRequestSchema, await readJson(request))
    const outcome = deps.processes.start(start)
    if ('error' in outcome) {
      throw new RequestError(
        outcome.error,
        outcome.error === 'process_key_conflict'
          ? 'This processKey already names a different request'
          : 'Too many processes are running'
      )
    }
    return eventStream(outcome.record, 0)
  }

  const processRoute = /^\/v1\/processes\/([^/]+)\/(events|signal)$/.exec(pathname)
  if (processRoute) {
    const key = parse(sandboxAgentProcessKeySchema, decodePathSegment(processRoute[1]))
    if (processRoute[2] === 'events') {
      if (method !== 'GET') throw new RequestError('method_not_allowed', 'Use GET')
      const record = deps.processes.get(key)
      if (!record) throw new RequestError('not_found', 'No process has this processKey')
      return eventStream(record, parseSeq(url.searchParams.get('from')))
    }
    if (method !== 'POST') throw new RequestError('method_not_allowed', 'Use POST')
    const { signal } = parse(signalProcessRequestSchema, await readJson(request))
    return json({ delivered: deps.processes.signal(key, signal) })
  }

  if (pathname === SANDBOX_AGENT_ROUTES.fileStat) {
    if (method !== 'GET') throw new RequestError('method_not_allowed', 'Use GET')
    const { path } = parse(pathQuerySchema, queryOf(url))
    return json(fileStatResponseSchema.parse(await deps.files.stat(path)))
  }

  if (pathname === SANDBOX_AGENT_ROUTES.fileList) {
    if (method !== 'GET') throw new RequestError('method_not_allowed', 'Use GET')
    const { path, depth } = parse(listFilesQuerySchema, queryOf(url))
    return json(await deps.files.list(path, depth))
  }

  if (pathname === SANDBOX_AGENT_ROUTES.files) {
    if (method === 'GET') {
      const { path, maxBytes } = parse(readFileQuerySchema, queryOf(url))
      const { size, body } = await deps.files.read(path, maxBytes)
      return new Response(body, {
        headers: {
          'Content-Type': 'application/octet-stream',
          [SANDBOX_AGENT_FILE_SIZE_HEADER]: String(size),
        },
      })
    }
    if (method === 'PUT') {
      const { path } = parse(pathQuerySchema, queryOf(url))
      await deps.files.write(path, request.body)
      return new Response(null, { status: 204 })
    }
    if (method === 'DELETE') {
      const { path } = parse(pathQuerySchema, queryOf(url))
      await deps.files.remove(path)
      return new Response(null, { status: 204 })
    }
    throw new RequestError('method_not_allowed', 'Use GET, PUT, or DELETE')
  }

  if (pathname === SANDBOX_AGENT_ROUTES.lifetime) {
    if (method !== 'POST') throw new RequestError('method_not_allowed', 'Use POST')
    const { ttlMs } = parse(lifetimeRequestSchema, await readJson(request))
    return json({ remainingMs: deps.lifetime.extend(ttlMs) })
  }

  throw new RequestError('not_found', 'No such route')
}

/** Serves the protocol until the process exits. */
export function startAgentServer(deps: AgentServerDependencies) {
  return Bun.serve({
    hostname: deps.host,
    port: deps.port,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    maxRequestBodySize: MAX_UPLOAD_BYTES,
    async fetch(request, server) {
      if (server.pendingRequests > MAX_PENDING_REQUESTS) {
        return errorResponse('overloaded', 'Too many requests are in flight')
      }
      const url = new URL(request.url)
      if (url.pathname === SANDBOX_AGENT_ROUTES.healthz && request.method === 'GET') {
        const health: HealthzResponse = {
          ok: true,
          protocol: SANDBOX_AGENT_PROTOCOL_VERSION,
          agentVersion: SANDBOX_AGENT_VERSION,
        }
        return json(health)
      }
      if (!isAuthorized(request.headers.get('authorization'), deps.tokenSha256)) {
        return errorResponse('unauthorized', 'A valid bearer token is required')
      }
      try {
        return await route(request, url, deps)
      } catch (error) {
        if (error instanceof RequestError || error instanceof FileOperationError) {
          return errorResponse(error.code, error.message, error.observedBytes)
        }
        logger.error('Sandbox agent request failed', {
          method: request.method,
          route: url.pathname,
          error: getErrorMessage(error),
        })
        return errorResponse('internal', 'Internal agent error')
      }
    },
  })
}
