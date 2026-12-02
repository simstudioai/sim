import { createLogger } from '@sim/logger'
import {
  encodeNdjson,
  type FileStatResponse,
  fileStatResponseSchema,
  type HealthzResponse,
  type ListFilesResponse,
  lifetimeRequestSchema,
  listFilesQuerySchema,
  NDJSON_CONTENT_TYPE,
  pathQuerySchema,
  readFileQuerySchema,
  SANDBOX_AGENT_FILE_SIZE_HEADER,
  SANDBOX_AGENT_HEARTBEAT_MS,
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
import {
  FileOperationError,
  listDirectory,
  openFileForRead,
  removePath,
  statFile,
  writeFileAtomically,
} from '@/files'
import type { Lifetime } from '@/lifetime'
import type { ProcessRecord, ProcessTable, RecordedEvent } from '@/processes'

const logger = createLogger('SandboxAgentServer')

/** Version reported by `/healthz`; tracks this package's version. */
export const SANDBOX_AGENT_VERSION = '0.1.0'

/** Largest JSON request body the agent reads. */
const MAX_JSON_BODY_BYTES = 1024 * 1024

/**
 * Largest file upload. Bun refuses bigger bodies before the handler runs; sandbox disk is
 * bounded far below this by the pod's ephemeral-storage limit.
 */
const MAX_UPLOAD_BYTES = 16 * 1024 * 1024 * 1024

/** Seconds a connection may sit with no traffic; event streams send heartbeats well inside it. */
const IDLE_TIMEOUT_SECONDS = 120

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
  internal: 500,
}

export interface AgentServerDependencies {
  tokenSha256: Buffer
  host: string
  port: number
  /** File operations for `user=user` requests: the unprivileged file worker. */
  userFiles: FileAccess
  processes: ProcessTable
  lifetime: Lifetime
}

/** One identity's file operations; the daemon's own (root) or the file worker's. */
interface FileAccess {
  stat(path: string): Promise<FileStatResponse>
  list(path: string, depth: number): Promise<ListFilesResponse>
  remove(path: string): Promise<void>
  read(
    path: string,
    maxBytes: number | undefined
  ): Promise<{ size: number; body: ReadableStream<Uint8Array> }>
  write(path: string, body: ReadableStream<Uint8Array> | null): Promise<void>
}

const ROOT_FILES: FileAccess = {
  stat: statFile,
  list: listDirectory,
  remove: removePath,
  read: openFileForRead,
  write: writeFileAtomically,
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
  const text = await request.text()
  if (Buffer.byteLength(text) > MAX_JSON_BODY_BYTES) {
    throw new RequestError('too_large', 'JSON body is too large')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new RequestError('invalid_request', 'Body is not valid JSON')
  }
}

/**
 * Streams a record's events from `from` as NDJSON until the record finishes, with heartbeats
 * while it is quiet. Disconnecting detaches the stream and leaves the process running.
 */
function eventStream(record: ProcessRecord, from: number): Response {
  let detach = () => {}
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let closed = false
  const stop = () => {
    closed = true
    detach()
    clearInterval(heartbeat)
  }
  const body = new ReadableStream<string>({
    start(controller) {
      const end = () => {
        if (closed) return
        stop()
        controller.close()
      }
      const send = (event: RecordedEvent) => {
        if (closed) return
        controller.enqueue(encodeNdjson(event))
        if (event.type === 'exit' || event.type === 'rejected') end()
      }
      heartbeat = setInterval(() => {
        if (!closed) controller.enqueue(encodeNdjson({ type: 'heartbeat' }))
      }, SANDBOX_AGENT_HEARTBEAT_MS)
      detach = record.subscribe(from, send)
      if (closed) detach()
      if (record.finished) end()
    },
    cancel: stop,
  })
  return new Response(body, { headers: { 'Content-Type': NDJSON_CONTENT_TYPE } })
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
    const key = parse(sandboxAgentProcessKeySchema, decodeURIComponent(processRoute[1]))
    const record = deps.processes.get(key)
    if (!record) throw new RequestError('not_found', 'No process has this processKey')
    if (processRoute[2] === 'events') {
      if (method !== 'GET') throw new RequestError('method_not_allowed', 'Use GET')
      return eventStream(record, parseSeq(url.searchParams.get('from')))
    }
    if (method !== 'POST') throw new RequestError('method_not_allowed', 'Use POST')
    const { signal } = parse(signalProcessRequestSchema, await readJson(request))
    return json({ delivered: record.signal(signal) })
  }

  const files = (user: 'root' | 'user') => (user === 'root' ? ROOT_FILES : deps.userFiles)

  if (pathname === SANDBOX_AGENT_ROUTES.fileStat) {
    if (method !== 'GET') throw new RequestError('method_not_allowed', 'Use GET')
    const { path, user } = parse(pathQuerySchema, queryOf(url))
    return json(fileStatResponseSchema.parse(await files(user).stat(path)))
  }

  if (pathname === SANDBOX_AGENT_ROUTES.fileList) {
    if (method !== 'GET') throw new RequestError('method_not_allowed', 'Use GET')
    const { path, depth, user } = parse(listFilesQuerySchema, queryOf(url))
    return json(await files(user).list(path, depth))
  }

  if (pathname === SANDBOX_AGENT_ROUTES.files) {
    if (method === 'GET') {
      const { path, maxBytes, user } = parse(readFileQuerySchema, queryOf(url))
      const { size, body } = await files(user).read(path, maxBytes)
      return new Response(body, {
        headers: {
          'Content-Type': 'application/octet-stream',
          [SANDBOX_AGENT_FILE_SIZE_HEADER]: String(size),
        },
      })
    }
    if (method === 'PUT') {
      const { path, user } = parse(pathQuerySchema, queryOf(url))
      await files(user).write(path, request.body)
      return new Response(null, { status: 204 })
    }
    if (method === 'DELETE') {
      const { path, user } = parse(pathQuerySchema, queryOf(url))
      await files(user).remove(path)
      return new Response(null, { status: 204 })
    }
    throw new RequestError('method_not_allowed', 'Use GET, PUT, or DELETE')
  }

  if (pathname === SANDBOX_AGENT_ROUTES.lifetime) {
    if (method !== 'POST') throw new RequestError('method_not_allowed', 'Use POST')
    const { expiresAtMs } = parse(lifetimeRequestSchema, await readJson(request))
    return json({ expiresAtMs: deps.lifetime.extend(expiresAtMs) })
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
    async fetch(request) {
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
