import { EventEmitter } from 'node:events'
import {
  createMockRedis,
  getMockLogger,
  inputValidationMock,
  inputValidationMockFns,
  redisConfigMockFns,
  setEnv,
} from '@sim/testing'
import { networkConfigMock, networkConfigMockFns } from '@sim/testing/mocks/network-config.mock'
import { sleep } from '@sim/utils/helpers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REMOTE_WORKER_MAX_MESSAGE_BYTES } from '@/lib/execution/isolated-vm-limits'

type MockProc = EventEmitter & {
  connected: boolean
  stderr: EventEmitter
  send: (message: unknown) => boolean
  kill: () => boolean
}

type SpawnFactory = () => MockProc
type RedisEval = (...args: unknown[]) => unknown | Promise<unknown>
type SecureFetchImpl = (...args: unknown[]) => unknown | Promise<unknown>

function createBaseProc(): MockProc {
  const proc = new EventEmitter() as MockProc
  proc.connected = true
  proc.stderr = new EventEmitter()
  proc.send = () => true
  proc.kill = () => {
    if (!proc.connected) return true
    proc.connected = false
    setImmediate(() => proc.emit('exit', 0))
    return true
  }
  return proc
}

function createStartupFailureProc(): MockProc {
  const proc = createBaseProc()
  setImmediate(() => {
    proc.connected = false
    proc.emit('exit', 1)
  })
  return proc
}

function createReadyProc(result: unknown): MockProc {
  const proc = createBaseProc()
  proc.send = (message: unknown) => {
    const msg = message as { type?: string; executionId?: number }
    if (msg.type === 'execute') {
      setImmediate(() => {
        proc.emit('message', {
          type: 'result',
          executionId: msg.executionId,
          result: { result, stdout: '' },
        })
      })
    }
    return true
  }
  setImmediate(() => proc.emit('message', { type: 'ready' }))
  return proc
}

function createReadyProcWithDelay(delayMs: number): MockProc {
  const proc = createBaseProc()
  proc.send = (message: unknown) => {
    const msg = message as { type?: string; executionId?: number; request?: { requestId?: string } }
    if (msg.type === 'execute') {
      setTimeout(() => {
        proc.emit('message', {
          type: 'result',
          executionId: msg.executionId,
          result: { result: msg.request?.requestId ?? 'unknown', stdout: '' },
        })
      }, delayMs)
    }
    return true
  }
  setImmediate(() => proc.emit('message', { type: 'ready' }))
  return proc
}

type ControllableReadyProc = {
  spawn: SpawnFactory
  dispatched: Promise<void>
  /** Answers `executionId`, by default the latest one. */
  release: (result?: unknown, executionId?: number) => void
  /** Every message the pool sent the worker, in order. */
  sent: Array<{ type?: string; executionId?: number }>
}

/**
 * A ready worker whose execution is held open until {@link ControllableReadyProc.release}
 * is called. {@link ControllableReadyProc.dispatched} resolves the moment the worker
 * receives its `execute` message — i.e. once the scheduler has counted the execution as
 * active — giving tests a deterministic, event-driven signal that the concurrency slot is
 * occupied without relying on wall-clock delays. The proc is built inside {@link spawn} so
 * its `ready` event is emitted only after the module attaches its listeners.
 */
function createControllableReadyProc(): ControllableReadyProc {
  let markDispatched: () => void = () => {}
  const dispatched = new Promise<void>((resolve) => {
    markDispatched = resolve
  })
  let proc: MockProc | undefined
  let lastExecutionId = 0
  const sent: ControllableReadyProc['sent'] = []

  const spawn: SpawnFactory = () => {
    const current = createBaseProc()
    current.send = (message: unknown) => {
      const msg = message as { type?: string; executionId?: number }
      sent.push(msg)
      if (msg.type === 'execute') {
        lastExecutionId = msg.executionId ?? 0
        markDispatched()
      }
      return true
    }
    setImmediate(() => current.emit('message', { type: 'ready' }))
    proc = current
    return current
  }

  const release = (result: unknown = 'released', executionId = lastExecutionId) => {
    proc?.emit('message', {
      type: 'result',
      executionId,
      result: { result, stdout: '' },
    })
  }

  return { spawn, dispatched, release, sent }
}

function createReadyFetchProxyProc(fetchMessage: { url: string; optionsJson?: string }): MockProc {
  const proc = createBaseProc()
  let currentExecutionId = 0

  proc.send = (message: unknown) => {
    const msg = message as { type?: string; executionId?: number; request?: { requestId?: string } }

    if (msg.type === 'execute') {
      currentExecutionId = msg.executionId ?? 0
      setImmediate(() => {
        proc.emit('message', {
          type: 'fetch',
          executionId: currentExecutionId,
          fetchId: 1,
          requestId: msg.request?.requestId ?? 'fetch-test',
          url: fetchMessage.url,
          optionsJson: fetchMessage.optionsJson,
        })
      })
      return true
    }

    if (msg.type === 'fetchResponse') {
      const fetchResponse = message as { response?: string }
      setImmediate(() => {
        proc.emit('message', {
          type: 'result',
          executionId: currentExecutionId,
          result: { result: fetchResponse.response ?? '', stdout: '' },
        })
      })
      return true
    }

    return true
  }

  setImmediate(() => proc.emit('message', { type: 'ready' }))
  return proc
}

/** A worker whose code starts a POST it never awaits and returns at once. */
function createUnawaitedFetchProc(): MockProc {
  const proc = createBaseProc()
  proc.send = (message: unknown) => {
    const msg = message as { type?: string; executionId?: number }
    if (msg.type === 'execute') {
      setImmediate(() => {
        proc.emit('message', {
          type: 'fetch',
          executionId: msg.executionId,
          fetchId: 1,
          requestId: 'req-unawaited',
          url: 'https://hook.example/write',
          optionsJson: JSON.stringify({ method: 'POST' }),
        })
        proc.emit('message', {
          type: 'result',
          executionId: msg.executionId,
          result: { result: 'returned', stdout: '' },
        })
      })
    }
    return true
  }
  setImmediate(() => proc.emit('message', { type: 'ready' }))
  return proc
}

const { mockSpawn, mockExecSync } = vi.hoisted(() => ({
  mockSpawn: vi.fn(),
  mockExecSync: vi.fn(() => Buffer.from('v23.11.0')),
}))

const mockSecureFetch = inputValidationMockFns.mockSecureFetchWithValidation
const mockGetRedisClient = redisConfigMockFns.mockGetRedisClient
const mockResolveOutboundRoute = networkConfigMockFns.mockResolveOutboundRoute
networkConfigMockFns.mockIsOutboundRoutingEnabled.mockReturnValue(true)

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@/lib/core/network/config.server', () => networkConfigMock)
// A small frame limit, so a frame past it is cheap to build; the e2e covers the real 128 MiB.
vi.mock('@/lib/execution/isolated-vm-limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/execution/isolated-vm-limits')>()),
  REMOTE_WORKER_MAX_MESSAGE_BYTES: 64 * 1024,
}))
vi.mock('node:child_process', () => ({
  execSync: mockExecSync,
  spawn: mockSpawn,
}))

async function loadExecutionModule(options: {
  envOverrides?: Record<string, string>
  spawns: SpawnFactory[]
  redisEvalImpl?: RedisEval
  secureFetchImpl?: SecureFetchImpl
}) {
  const spawnQueue = [...options.spawns]
  mockSpawn.mockImplementation(() => {
    const next = spawnQueue.shift()
    if (!next) {
      throw new Error('No mock spawn factory configured')
    }
    return next() as ReturnType<typeof mockSpawn>
  })

  if (options.secureFetchImpl) {
    mockSecureFetch.mockImplementation(options.secureFetchImpl)
  } else {
    mockSecureFetch.mockImplementation(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Map<string, string>(),
      text: async () => '',
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(0),
    }))
  }

  setEnv({
    IVM_POOL_SIZE: '1',
    IVM_MAX_CONCURRENT: '100',
    IVM_MAX_PER_WORKER: '100',
    IVM_WORKER_IDLE_TIMEOUT_MS: '60000',
    IVM_MAX_QUEUE_SIZE: '10',
    IVM_MAX_ACTIVE_PER_OWNER: '100',
    IVM_MAX_QUEUED_PER_OWNER: '10',
    IVM_MAX_OWNER_WEIGHT: '5',
    IVM_DISTRIBUTED_MAX_INFLIGHT_PER_OWNER: '100',
    IVM_DISTRIBUTED_LEASE_MIN_TTL_MS: '1000',
    IVM_LEASE_REDIS_DEADLINE_MS: '1000',
    IVM_QUEUE_TIMEOUT_MS: '1000',
    IVM_MAX_FETCH_RESPONSE_BYTES: '',
    IVM_MAX_FETCH_RESPONSE_CHARS: '',
    IVM_MAX_FETCH_URL_LENGTH: '',
    IVM_MAX_FETCH_OPTIONS_JSON_CHARS: '',
    IVM_REMOTE_WORKER_URL: '',
    IVM_REMOTE_WORKER_TOKEN: '',
    ...(options.envOverrides ?? {}),
  })

  const redis = createMockRedis()
  if (options.redisEvalImpl) redis.eval.mockImplementation(options.redisEvalImpl)
  else redis.eval.mockResolvedValue(1)
  mockGetRedisClient.mockReturnValue(redis)

  vi.resetModules()

  const mod = await import('@/lib/execution/isolated-vm')
  return { ...mod, spawnMock: mockSpawn, secureFetchMock: mockSecureFetch }
}

/** A worker host that never accepts the connection, as when it is down or unroutable. */
class UnreachableWebSocket extends EventTarget {
  static readonly OPEN = 1
  static attempts = 0
  readyState = 0

  constructor() {
    super()
    UnreachableWebSocket.attempts++
    setImmediate(() => {
      this.readyState = 3
      this.dispatchEvent(new Event('error'))
      this.dispatchEvent(Object.assign(new Event('close'), { code: 1006, reason: '' }))
    })
  }

  send() {}
  close() {}
}

/**
 * A worker host that accepts the connection, then never answers: no `ready`, no heartbeat.
 * `authReceived` settles once the latest connection has sent its auth frame.
 */
class SilentWebSocket extends EventTarget {
  static readonly OPEN = 1
  static attempts = 0
  static authReceived: Promise<void> = Promise.resolve()
  private markAuthReceived = () => {}
  readyState = 0

  constructor() {
    super()
    SilentWebSocket.attempts++
    SilentWebSocket.authReceived = new Promise((resolve) => {
      this.markAuthReceived = resolve
    })
    setImmediate(() => {
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    })
  }

  send() {
    this.markAuthReceived()
  }

  close() {}
}

/**
 * A worker host that accepts every connection and answers each execution. A test closes one by
 * setting `readyState` to CLOSING, the state a connection is in before its close event arrives.
 * Like the real host, it closes the connection (1009) on a frame over its message limit. Each
 * connection's auth takes the next entry of `authReplies`: a close code, `silent` for no answer, or
 * `ready` (the default once they run out); `ready` arrives after `readyDelayMs`.
 */
class ReachableWebSocket extends EventTarget {
  static readonly OPEN = 1
  static readonly instances: ReachableWebSocket[] = []
  static authReplies: Array<number | 'ready' | 'silent'> = []
  static readyDelayMs = 0
  readyState = 0
  readonly executionIds: number[] = []

  constructor() {
    super()
    ReachableWebSocket.instances.push(this)
    setImmediate(() => {
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    })
  }

  send(data: string) {
    if (Buffer.byteLength(data) > REMOTE_WORKER_MAX_MESSAGE_BYTES) {
      this.hostClose(1009)
      return
    }
    const message = JSON.parse(data) as { type: string; executionId?: number }
    if (message.type === 'auth') {
      const reply = ReachableWebSocket.authReplies.shift() ?? 'ready'
      if (reply === 'silent') return
      if (reply !== 'ready') this.hostClose(reply)
      else if (ReachableWebSocket.readyDelayMs === 0) this.reply({ type: 'ready' })
      else setTimeout(() => this.reply({ type: 'ready' }), ReachableWebSocket.readyDelayMs)
      return
    }
    this.receive(message)
  }

  protected receive(message: { type: string; executionId?: number }) {
    if (message.type === 'execute' && message.executionId !== undefined) {
      this.executionIds.push(message.executionId)
      this.reply({
        type: 'result',
        executionId: message.executionId,
        result: { result: 'ran remotely', stdout: '' },
      })
    }
  }

  close() {}

  protected reply(message: unknown) {
    setImmediate(() =>
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
    )
  }

  hostClose(code: number) {
    this.readyState = 3
    setImmediate(() => this.dispatchEvent(Object.assign(new Event('close'), { code, reason: '' })))
  }
}

/**
 * A reachable host whose code makes one call back to the app (`call`, a `fetch` or `broker`
 * message) and returns the app's raw response to it as the result.
 */
class CallingWebSocket extends ReachableWebSocket {
  static call: Record<string, unknown> = {}
  private executionId = 0

  protected override receive(message: { type: string; executionId?: number }) {
    if (message.type === 'execute' && message.executionId !== undefined) {
      this.executionId = message.executionId
      this.reply({ ...CallingWebSocket.call, executionId: message.executionId })
      return
    }
    if (message.type === 'fetchResponse' || message.type === 'brokerResponse') {
      this.reply({
        type: 'result',
        executionId: this.executionId,
        result: { result: message, stdout: '' },
      })
    }
  }
}

/** A reachable host that holds every execution until {@link HoldingWebSocket.finish}. */
class HoldingWebSocket extends ReachableWebSocket {
  static held: Array<() => void> = []

  static finish() {
    for (const answer of HoldingWebSocket.held.splice(0)) answer()
  }

  protected override receive(message: { type: string; executionId?: number }) {
    if (message.type !== 'execute' || message.executionId === undefined) return
    this.executionIds.push(message.executionId)
    HoldingWebSocket.held.push(() =>
      this.reply({
        type: 'result',
        executionId: message.executionId,
        result: { result: 'ran remotely', stdout: '' },
      })
    )
  }
}

const REMOTE_WORKER_ENV = {
  IVM_REMOTE_WORKER_URL: 'ws://worker-host.internal:3100/v1/worker',
  IVM_REMOTE_WORKER_TOKEN: 'remote-worker-token-of-at-least-32-chars',
}

/** A string of quotes that passes `bytes` once JSON-encoded `times` times (each doubles a quote). */
function quotesEncodingPast(bytes: number, times: number): string {
  return '"'.repeat(Math.ceil(bytes / 2 ** times) + 1024)
}

describe('isolated-vm scheduler', () => {
  it('recovers from an initial spawn failure and drains queued work', async () => {
    const { executeInIsolatedVM, spawnMock } = await loadExecutionModule({
      spawns: [createStartupFailureProc, () => createReadyProc('ok')],
    })

    const result = await executeInIsolatedVM({
      code: 'return "ok"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-1',
    })

    expect(result.error).toBeUndefined()
    expect(result.result).toBe('ok')
    expect(spawnMock).toHaveBeenCalledTimes(2)
  })

  it('disposes the worker execution when the host timeout fires', async () => {
    const { spawn, sent } = createControllableReadyProc()
    const { executeInIsolatedVM } = await loadExecutionModule({ spawns: [spawn] })

    const result = await executeInIsolatedVM({
      code: 'await new Promise(() => {})',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 10,
      requestId: 'req-hung',
    })

    expect(result.termination).toBe('timeout')
    const executed = sent.find((message) => message.type === 'execute')
    expect(executed?.executionId).toBeDefined()
    expect(sent).toContainEqual({ type: 'cancel', executionId: executed?.executionId })
  })

  it('spawns workers with an allowlisted env, never the parent process.env', async () => {
    const ALLOWED_WORKER_ENV_KEYS = new Set([
      'PATH',
      'NODE_ENV',
      'IVM_MAX_STDOUT_CHARS',
      'IVM_MAX_FETCH_OPTIONS_JSON_CHARS',
      'TZ',
      'LANG',
      'LC_ALL',
      'SYSTEMROOT',
      'WINDIR',
      'COMSPEC',
      'PATHEXT',
      'TEMP',
      'TMP',
    ])
    vi.stubEnv('SIM_SANDBOX_SECRET_CANARY', 'must-not-reach-worker')
    try {
      const { executeInIsolatedVM, spawnMock } = await loadExecutionModule({
        spawns: [() => createReadyProc('ok')],
      })

      await executeInIsolatedVM({
        code: 'return "ok"',
        params: {},
        envVars: {},
        contextVariables: {},
        timeoutMs: 100,
        requestId: 'req-env',
      })

      expect(spawnMock).toHaveBeenCalledTimes(1)
      const spawnOptions = spawnMock.mock.calls[0]?.[2] as
        { env?: Record<string, string> } | undefined
      expect(spawnOptions?.env).toBeDefined()
      const workerEnv = spawnOptions?.env ?? {}

      expect(workerEnv.SIM_SANDBOX_SECRET_CANARY).toBeUndefined()
      for (const secretKey of [
        'DATABASE_URL',
        'REDIS_URL',
        'ENCRYPTION_KEY',
        'BETTER_AUTH_SECRET',
        'STRIPE_SECRET_KEY',
        'OPENAI_API_KEY',
        'AWS_SECRET_ACCESS_KEY',
      ]) {
        expect(workerEnv[secretKey]).toBeUndefined()
      }
      for (const key of Object.keys(workerEnv)) {
        expect(
          ALLOWED_WORKER_ENV_KEYS.has(key),
          `unexpected env var forwarded to sandbox worker: ${key}`
        ).toBe(true)
      }
      expect(workerEnv.PATH).toBe(process.env.PATH)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('never falls back to a local worker while a worker host is configured', async () => {
    vi.stubGlobal('WebSocket', UnreachableWebSocket)
    try {
      const { executeInIsolatedVM, spawnMock } = await loadExecutionModule({
        envOverrides: {
          IVM_REMOTE_WORKER_URL: 'ws://worker-host.internal:3100/v1/worker',
          IVM_REMOTE_WORKER_TOKEN: 'remote-worker-token-of-at-least-32-chars',
        },
        spawns: [() => createReadyProc('ran locally')],
      })

      const result = await executeInIsolatedVM({
        code: 'return "ran locally"',
        params: {},
        envVars: {},
        contextVariables: {},
        timeoutMs: 100,
        requestId: 'req-remote-down',
      })

      expect(result.result).toBeNull()
      expect(result.error?.isSystemError).toBe(true)
      expect(spawnMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('moves an execution to a new worker when its connection closed before it was sent', async () => {
    ReachableWebSocket.instances.length = 0
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_REMOTE_WORKER_URL: 'ws://worker-host.internal:3100/v1/worker',
        IVM_REMOTE_WORKER_TOKEN: 'remote-worker-token-of-at-least-32-chars',
      },
      spawns: [],
    })
    const request = {
      code: 'return 1',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
    }

    const warm = await executeInIsolatedVM({ ...request, requestId: 'req-warm' })
    expect(warm.result).toBe('ran remotely')
    const [closing] = ReachableWebSocket.instances
    if (!closing) throw new Error('Expected the first worker connection')
    closing.readyState = 2

    const result = await executeInIsolatedVM({ ...request, requestId: 'req-after-close' })

    expect(result.error).toBeUndefined()
    expect(result.result).toBe('ran remotely')
    expect(closing.executionIds).toHaveLength(1)
    expect(ReachableWebSocket.instances).toHaveLength(2)
  })

  it('runs overlapping executions on one local worker, which has no other host to spread to', async () => {
    const worker = createControllableReadyProc()
    const { executeInIsolatedVM, spawnMock } = await loadExecutionModule({
      envOverrides: { IVM_POOL_SIZE: '4' },
      spawns: [worker.spawn],
    })
    const request = {
      code: 'return 1',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 1000,
    }

    const first = executeInIsolatedVM({ ...request, requestId: 'req-local-1' })
    await worker.dispatched
    const second = executeInIsolatedVM({ ...request, requestId: 'req-local-2' })
    await vi.waitFor(() => expect(worker.sent).toHaveLength(2))
    for (const { executionId } of worker.sent) worker.release('ran locally', executionId)

    expect([(await first).result, (await second).result]).toEqual(['ran locally', 'ran locally'])
    expect(spawnMock).toHaveBeenCalledTimes(1)
  })

  it('rejects new requests when the queue is full', async () => {
    const holder = createControllableReadyProc()
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_MAX_CONCURRENT: '1',
        IVM_MAX_QUEUE_SIZE: '1',
        IVM_QUEUE_TIMEOUT_MS: '50',
      },
      spawns: [holder.spawn],
    })

    // Occupy the single global concurrency slot with an active execution. Awaiting
    // `dispatched` is event-driven, so the queue state below is fully deterministic.
    const holderPromise = executeInIsolatedVM({
      code: 'return "holder"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 1000,
      requestId: 'req-holder',
      ownerKey: 'user:holder',
    })
    await holder.dispatched

    // With the slot held, this request lands in the queue (size 1, now full)...
    const queuedPromise = executeInIsolatedVM({
      code: 'return 1',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-2',
      ownerKey: 'user:a',
    })

    // ...and this one overflows it and is rejected immediately.
    const rejected = await executeInIsolatedVM({
      code: 'return 2',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-3',
      ownerKey: 'user:b',
    })

    expect(rejected.error?.message).toContain('at capacity')

    const queued = await queuedPromise
    expect(queued.error?.message).toContain('timed out waiting')

    holder.release()
    await holderPromise
  })

  it('enforces per-owner queued limit', async () => {
    const holder = createControllableReadyProc()
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_MAX_CONCURRENT: '1',
        IVM_MAX_QUEUED_PER_OWNER: '1',
        IVM_QUEUE_TIMEOUT_MS: '50',
      },
      spawns: [holder.spawn],
    })

    // Hold the single global slot with one of the owner's executions so the next
    // requests deterministically queue instead of dispatching.
    const holderPromise = executeInIsolatedVM({
      code: 'return "holder"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 1000,
      requestId: 'req-holder',
      ownerKey: 'user:hog',
    })
    await holder.dispatched

    // First queued request for the owner fills their per-owner queue allowance...
    const queuedPromise = executeInIsolatedVM({
      code: 'return 1',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-4',
      ownerKey: 'user:hog',
    })

    // ...so the second is rejected for exceeding the per-owner queued limit.
    const rejected = await executeInIsolatedVM({
      code: 'return 2',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-5',
      ownerKey: 'user:hog',
    })

    expect(rejected.error?.message).toContain('Too many concurrent')

    const queued = await queuedPromise
    expect(queued.error?.message).toContain('timed out waiting')

    holder.release()
    await holderPromise
  })

  it('enforces distributed owner in-flight lease limit', async () => {
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_DISTRIBUTED_MAX_INFLIGHT_PER_OWNER: '1',
      },
      spawns: [() => createReadyProc('ok')],
      redisEvalImpl: (...args: unknown[]) => {
        const script = String(args[0] ?? '')
        if (script.includes('ZREMRANGEBYSCORE')) {
          return 0
        }
        return 1
      },
    })

    const result = await executeInIsolatedVM({
      code: 'return "blocked"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-6',
      ownerKey: 'user:distributed',
    })

    expect(result.error?.message).toContain('Too many concurrent')
    expect(result.result).toBeNull()
  })

  it('falls back to local limits when the lease evaluation errors', async () => {
    const { executeInIsolatedVM } = await loadExecutionModule({
      spawns: [() => createReadyProc('ok')],
      redisEvalImpl: (...args: unknown[]) => {
        const script = String(args[0] ?? '')
        if (script.includes('ZREMRANGEBYSCORE')) {
          throw new Error('redis timeout')
        }
        return 1
      },
    })

    const result = await executeInIsolatedVM({
      code: 'return "ok"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-8',
      ownerKey: 'user:redis-error',
    })

    expect(result.error).toBeUndefined()
    expect(result.result).toBe('ok')
  })

  it('falls back to local limits when the lease round trip exceeds its deadline', async () => {
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_LEASE_REDIS_DEADLINE_MS: '5',
      },
      spawns: [() => createReadyProc('ok')],
      redisEvalImpl: (...args: unknown[]) => {
        const script = String(args[0] ?? '')
        // Never settles, so only the deadline can decide the outcome.
        if (script.includes('ZREMRANGEBYSCORE')) {
          return new Promise<number>(() => {})
        }
        return 1
      },
    })

    const result = await executeInIsolatedVM({
      code: 'return "ok"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-9',
      ownerKey: 'user:redis-slow',
    })

    expect(result.error).toBeUndefined()
    expect(result.result).toBe('ok')
  })

  it('releases a lease that Redis registers after the local deadline', async () => {
    const scripts: string[] = []
    let completeAcquire!: (value: number) => void
    const lateAcquire = new Promise<number>((resolve) => {
      completeAcquire = resolve
    })
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_LEASE_REDIS_DEADLINE_MS: '5',
      },
      spawns: [() => createReadyProc('ok')],
      redisEvalImpl: (...args: unknown[]) => {
        const script = String(args[0] ?? '')
        scripts.push(script)
        // Settles only once the test says so, standing in for a script the
        // deadline abandoned locally but that Redis still runs to completion.
        if (script.includes('ZREMRANGEBYSCORE')) return lateAcquire
        return 1
      },
    })

    const result = await executeInIsolatedVM({
      code: 'return "ok"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-11',
      ownerKey: 'user:redis-late',
    })
    completeAcquire(1)

    expect(result.error).toBeUndefined()
    expect(scripts.some((script) => script.includes("'ZREM'"))).toBe(true)
  })

  it('ignores a non-positive configured deadline instead of abandoning every lease', async () => {
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_DISTRIBUTED_MAX_INFLIGHT_PER_OWNER: '1',
        IVM_LEASE_REDIS_DEADLINE_MS: '-1',
      },
      spawns: [() => createReadyProc('ok')],
      redisEvalImpl: async (...args: unknown[]) => {
        const script = String(args[0] ?? '')
        if (script.includes('ZREMRANGEBYSCORE')) {
          // Arrives after a non-positive timer would already have fired, so the
          // answer only lands in time when the default deadline is restored.
          await sleep(25)
          return 0
        }
        return 1
      },
    })

    const result = await executeInIsolatedVM({
      code: 'return "ok"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-12',
      ownerKey: 'user:negative-deadline',
    })

    expect(result.error?.message).toContain('Too many concurrent')
  })

  it('releases the lease when abort races an undetermined acquisition', async () => {
    const scripts: string[] = []
    let markLeaseRequested!: () => void
    const leaseRequested = new Promise<void>((resolve) => {
      markLeaseRequested = resolve
    })
    const { executeInIsolatedVM, spawnMock } = await loadExecutionModule({
      envOverrides: {
        IVM_LEASE_REDIS_DEADLINE_MS: '5',
      },
      spawns: [() => createReadyProc('unused')],
      redisEvalImpl: (...args: unknown[]) => {
        const script = String(args[0] ?? '')
        scripts.push(script)
        // Never settles, so the deadline decides and Redis may still register
        // the lease id afterwards.
        if (script.includes('ZREMRANGEBYSCORE')) {
          markLeaseRequested()
          return new Promise<number>(() => {})
        }
        return 1
      },
    })
    const controller = new AbortController()

    const execution = executeInIsolatedVM(
      {
        code: 'return "unused"',
        params: {},
        envVars: {},
        contextVariables: {},
        timeoutMs: 100,
        requestId: 'req-abort-undetermined',
        ownerKey: 'user:cancelled-undetermined',
      },
      { signal: controller.signal }
    )
    await leaseRequested
    controller.abort(new DOMException('user', 'AbortError'))

    await expect(execution).resolves.toMatchObject({
      termination: 'cancelled',
      error: { name: 'AbortError' },
    })
    expect(scripts.some((script) => script.includes("'ZREM'"))).toBe(true)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('reports cancellation when abort races a rejected distributed lease', async () => {
    const scripts: string[] = []
    let resolveLease!: (value: number) => void
    let markLeaseRequested!: () => void
    const leaseResult = new Promise<number>((resolve) => {
      resolveLease = resolve
    })
    const leaseRequested = new Promise<void>((resolve) => {
      markLeaseRequested = resolve
    })
    const { executeInIsolatedVM, spawnMock } = await loadExecutionModule({
      spawns: [() => createReadyProc('unused')],
      redisEvalImpl: (...args: unknown[]) => {
        const script = String(args[0] ?? '')
        scripts.push(script)
        if (script.includes('ZREMRANGEBYSCORE')) {
          markLeaseRequested()
          return leaseResult
        }
        return 1
      },
    })
    const controller = new AbortController()

    const execution = executeInIsolatedVM(
      {
        code: 'return "unused"',
        params: {},
        envVars: {},
        contextVariables: {},
        timeoutMs: 100,
        requestId: 'req-abort-lease',
        ownerKey: 'user:cancelled',
      },
      { signal: controller.signal }
    )
    await leaseRequested
    controller.abort(new DOMException('user', 'AbortError'))
    resolveLease(0)

    await expect(execution).resolves.toMatchObject({
      termination: 'cancelled',
      error: { name: 'AbortError' },
    })
    // Redis answered before its ZADD, so there is nothing to remove.
    expect(scripts.some((script) => script.includes("'ZREM'"))).toBe(false)
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('applies weighted owner scheduling when draining queued executions', async () => {
    const { executeInIsolatedVM } = await loadExecutionModule({
      envOverrides: {
        IVM_MAX_PER_WORKER: '1',
      },
      spawns: [() => createReadyProcWithDelay(1)],
    })

    const completionOrder: string[] = []
    const pushCompletion = (label: string) => (res: { result: unknown }) => {
      completionOrder.push(String(res.result ?? label))
      return res
    }

    const p1 = executeInIsolatedVM({
      code: 'return 1',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 500,
      requestId: 'a-1',
      ownerKey: 'user:a',
      ownerWeight: 2,
    }).then(pushCompletion('a-1'))

    const p2 = executeInIsolatedVM({
      code: 'return 2',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 500,
      requestId: 'a-2',
      ownerKey: 'user:a',
      ownerWeight: 2,
    }).then(pushCompletion('a-2'))

    const p3 = executeInIsolatedVM({
      code: 'return 3',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 500,
      requestId: 'b-1',
      ownerKey: 'user:b',
      ownerWeight: 1,
    }).then(pushCompletion('b-1'))

    const p4 = executeInIsolatedVM({
      code: 'return 4',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 500,
      requestId: 'b-2',
      ownerKey: 'user:b',
      ownerWeight: 1,
    }).then(pushCompletion('b-2'))

    const p5 = executeInIsolatedVM({
      code: 'return 5',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 500,
      requestId: 'a-3',
      ownerKey: 'user:a',
      ownerWeight: 2,
    }).then(pushCompletion('a-3'))

    await Promise.all([p1, p2, p3, p4, p5])

    expect(completionOrder.slice(0, 3)).toEqual(['a-1', 'a-2', 'a-3'])
    expect(completionOrder).toEqual(['a-1', 'a-2', 'a-3', 'b-1', 'b-2'])
  })

  it('restores each execution owner when a reused worker emits outside its scope', async () => {
    const { executeInIsolatedVM, spawnMock } = await loadExecutionModule({
      spawns: [
        () => {
          const proc = createReadyFetchProxyProc({ url: 'https://example.com' })
          const emit = proc.emit.bind(proc)
          proc.emit = (event, ...args: unknown[]) => {
            const message = args[0] as { type?: string } | undefined
            return event === 'message' && message?.type === 'fetch'
              ? context.runWithOutboundOrganization('wrong-ambient', () => emit(event, ...args))
              : emit(event, ...args)
          }
          return proc
        },
      ],
      secureFetchImpl: async () => {
        await context.resolveCurrentOutboundRoute()
        return new Response('ok')
      },
    })
    const context = await import('@/lib/core/network/context.server')

    for (const organizationId of ['org_a', 'org_b']) {
      const result = await context.runWithOutboundOrganization(organizationId, () =>
        executeInIsolatedVM({
          code: 'return "fetch"',
          params: {},
          envVars: {},
          contextVariables: {},
          timeoutMs: 1000,
          requestId: organizationId,
        })
      )
      expect(result.error).toBeUndefined()
    }
    expect(spawnMock).toHaveBeenCalledOnce()
    expect(mockResolveOutboundRoute.mock.calls).toEqual([['org_a'], ['org_b']])
  })

  it.each([undefined, -1])(
    'rejects fetch IPC with missing or inactive execution ID %s',
    async (executionId) => {
      const { executeInIsolatedVM, secureFetchMock } = await loadExecutionModule({
        spawns: [
          () => {
            const proc = createReadyFetchProxyProc({ url: 'https://example.com' })
            const emit = proc.emit.bind(proc)
            proc.emit = (event, ...args: unknown[]) => {
              const message = args[0] as { type?: string } | undefined
              if (event === 'message' && message?.type === 'fetch') {
                return emit(event, { ...message, executionId })
              }
              return emit(event, ...args)
            }
            return proc
          },
        ],
      })
      const result = await executeInIsolatedVM({
        code: 'return "fetch"',
        params: {},
        envVars: {},
        contextVariables: {},
        timeoutMs: 1000,
        requestId: 'inactive-fetch',
      })
      expect(JSON.parse(String(result.result))).toEqual({ error: 'Execution no longer active' })
      expect(secureFetchMock).not.toHaveBeenCalled()
    }
  )

  it('rejects oversized fetch options payloads before outbound call', async () => {
    const { executeInIsolatedVM, secureFetchMock } = await loadExecutionModule({
      envOverrides: {
        IVM_MAX_FETCH_OPTIONS_JSON_CHARS: '50',
      },
      spawns: [
        () =>
          createReadyFetchProxyProc({
            url: 'https://example.com',
            optionsJson: 'x'.repeat(100),
          }),
      ],
    })

    const result = await executeInIsolatedVM({
      code: 'return "fetch-options"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-fetch-options',
    })

    const payload = JSON.parse(String(result.result))
    expect(payload.error).toContain('Fetch options exceed maximum payload size')
    expect(secureFetchMock).not.toHaveBeenCalled()
  })

  it('rejects overly long fetch URLs before outbound call', async () => {
    const { executeInIsolatedVM, secureFetchMock } = await loadExecutionModule({
      envOverrides: {
        IVM_MAX_FETCH_URL_LENGTH: '30',
      },
      spawns: [
        () =>
          createReadyFetchProxyProc({
            url: 'https://example.com/path/to/a/very/long/resource',
          }),
      ],
    })

    const result = await executeInIsolatedVM({
      code: 'return "fetch-url"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-fetch-url',
    })

    const payload = JSON.parse(String(result.result))
    expect(payload.error).toContain('fetch URL exceeds maximum length')
    expect(secureFetchMock).not.toHaveBeenCalled()
  })

  it('returns a result only once the fetch policy decided a request the code never awaited', async () => {
    const { executeInIsolatedVM } = await loadExecutionModule({
      spawns: [createUnawaitedFetchProc],
    })
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '93.184.216.34',
      originalHostname: 'hook.example',
    })
    const decided: string[] = []
    let decide: (decision: 'stub') => void = () => {}
    const decision = new Promise<'stub'>((resolve) => {
      decide = resolve
    })
    let returned = false

    const running = executeInIsolatedVM(
      {
        code: 'fetch("https://hook.example/write", { method: "POST" }); return "returned"',
        params: {},
        envVars: {},
        contextVariables: {},
        timeoutMs: 1000,
        requestId: 'req-unawaited',
      },
      {
        fetchPolicy: async (request) => {
          decided.push(request.method)
          return decision
        },
      }
    ).then((result) => {
      returned = true
      return result
    })
    await vi.waitFor(() => expect(decided).toEqual(['POST']))

    expect(returned).toBe(false)
    decide('stub')
    expect((await running).result).toBe('returned')
    expect(inputValidationMockFns.mockSecureFetchWithPinnedIP).not.toHaveBeenCalled()
  })

  it('stops waiting for an unawaited request’s decision at the execution’s deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      const { executeInIsolatedVM } = await loadExecutionModule({
        spawns: [createUnawaitedFetchProc],
      })
      inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
        isValid: true,
        resolvedIP: '93.184.216.34',
        originalHostname: 'hook.example',
      })
      const decided: string[] = []

      const running = executeInIsolatedVM(
        {
          code: 'fetch("https://hook.example/write", { method: "POST" }); return "returned"',
          params: {},
          envVars: {},
          contextVariables: {},
          timeoutMs: 100,
          requestId: 'req-unawaited-slow',
        },
        {
          fetchPolicy: (request) => {
            decided.push(request.method)
            return new Promise<'stub'>(() => {})
          },
        }
      )
      await vi.waitFor(() => expect(decided).toEqual(['POST']))
      await vi.advanceTimersByTimeAsync(1100)

      expect((await running).result).toBe('returned')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not log a resolved secret from a failed fetch URL or error', async () => {
    const secret = 'fetch-path-secret-value'
    const requestUrl = `https://example.com/${secret}`
    const { executeInIsolatedVM } = await loadExecutionModule({
      spawns: [() => createReadyFetchProxyProc({ url: requestUrl })],
      secureFetchImpl: async () => {
        throw new Error(`Request failed for ${requestUrl}`)
      },
    })
    const mockLogger = getMockLogger('IsolatedVMExecution')

    const result = await executeInIsolatedVM({
      code: 'return "fetch-secret"',
      params: {},
      envVars: {},
      contextVariables: {},
      timeoutMs: 100,
      requestId: 'req-fetch-secret',
    })

    expect(JSON.parse(String(result.result)).error).toContain(secret)
    expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain(secret)
    expect(mockLogger.warn).toHaveBeenCalledWith('Isolated fetch failed', {
      requestId: 'req-fetch-secret',
      errorName: 'Error',
    })
  })
})

describe('isolated-vm remote worker host', () => {
  const request = {
    code: 'return 1',
    params: {},
    envVars: {},
    contextVariables: {},
    timeoutMs: 100,
  }
  const unavailable = 'sandbox host could not be reached'

  beforeEach(() => {
    UnreachableWebSocket.attempts = 0
    SilentWebSocket.attempts = 0
    ReachableWebSocket.instances.length = 0
    ReachableWebSocket.authReplies = []
    ReachableWebSocket.readyDelayMs = 0
    HoldingWebSocket.held = []
    // The pool's timers run on the fake clock; the fake sockets answer on real `setImmediate` turns.
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /**
   * Alternates a real `setImmediate` turn (the fake sockets' replies) with 50 ms on the fake clock
   * (backoffs, start timeouts) until `done`, failing after `maxMs` of fake time.
   */
  async function advanceUntil(done: () => boolean, maxMs = 30_000) {
    for (let elapsed = 0; !done(); elapsed += 50) {
      if (elapsed > maxMs) throw new Error(`Not done within ${maxMs}ms of fake time`)
      await new Promise((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(50)
    }
  }

  /** Advances the fake clock until `pending` settles; see {@link advanceUntil}. */
  async function settle<T>(pending: Promise<T>, maxMs?: number): Promise<T> {
    let settled = false
    const observed = pending.finally(() => {
      settled = true
    })
    await advanceUntil(() => settled, maxMs)
    return observed
  }

  /** Loads the pool against the worker host, with the production queue timeout unless overridden. */
  function loadRemote(
    envOverrides: Record<string, string> = {},
    options: { secureFetchImpl?: SecureFetchImpl; spawns?: SpawnFactory[] } = {}
  ) {
    return loadExecutionModule({
      envOverrides: { ...REMOTE_WORKER_ENV, IVM_QUEUE_TIMEOUT_MS: '300000', ...envOverrides },
      spawns: options.spawns ?? [],
      secureFetchImpl: options.secureFetchImpl,
    })
  }

  it('fails queued and new executions at once while the host refuses connections', async () => {
    vi.stubGlobal('WebSocket', UnreachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote()

    const first = await settle(
      Promise.all([
        executeInIsolatedVM({ ...request, requestId: 'req-down-1' }),
        executeInIsolatedVM({ ...request, requestId: 'req-down-2' }),
      ]),
      2000
    )
    const next = await settle(executeInIsolatedVM({ ...request, requestId: 'req-down-3' }), 100)

    for (const result of [...first, next]) {
      expect(result.error?.isSystemError).toBe(true)
      expect(result.error?.message).toContain(unavailable)
    }
    expect(UnreachableWebSocket.attempts).toBe(3)
  })

  it('fails once every retry is refused the token', async () => {
    ReachableWebSocket.authReplies = [4401, 4401, 4401]
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote()

    const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-unauthorized' }))

    expect(result.error?.isSystemError).toBe(true)
    expect(result.error?.message).toContain(unavailable)
    expect(ReachableWebSocket.instances).toHaveLength(3)
  })

  it('runs an execution whose first connection fails on a fresh connection', async () => {
    ReachableWebSocket.authReplies = [1011]
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote()

    const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-transient' }))

    expect(result.error).toBeUndefined()
    expect(result.result).toBe('ran remotely')
    expect(ReachableWebSocket.instances).toHaveLength(2)
  })

  it('waits for connections still opening before failing their executions', async () => {
    // Two of a cold pool's connections land on a dead host, and so does the retry, while the
    // other two reach a healthy host that is slow to start its workers.
    ReachableWebSocket.authReplies = [1011, 1011, 'ready', 'ready', 1011]
    ReachableWebSocket.readyDelayMs = 1000
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote({ IVM_POOL_SIZE: '4' })

    const results = await settle(
      Promise.all(
        [1, 2, 3, 4].map((n) => executeInIsolatedVM({ ...request, requestId: `req-cold-${n}` }))
      )
    )

    expect(results.map((result) => result.result)).toEqual(Array(4).fill('ran remotely'))
    // The three dead connections, then a pool that fills up under the overlapping executions.
    expect(ReachableWebSocket.instances).toHaveLength(7)
  })

  it('starts a new run of failures once the last one has gone stale', async () => {
    ReachableWebSocket.authReplies = [1011]
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote()
    const mockLogger = getMockLogger('IsolatedVMExecution')
    const controller = new AbortController()
    const abandoned = executeInIsolatedVM(
      { ...request, requestId: 'req-abandoned' },
      { signal: controller.signal }
    )
    await advanceUntil(() =>
      mockLogger.warn.mock.calls.some(
        ([message]) => message === 'Isolated-vm worker host connection failed; retrying'
      )
    )
    controller.abort()
    expect((await abandoned).termination).toBe('cancelled')

    vi.setSystemTime(Date.now() + 60_000)
    ReachableWebSocket.authReplies = [1011]
    const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-much-later' }))

    expect(result.result).toBe('ran remotely')
  })

  it('starts counting again after a busy refusal, since the host answered', async () => {
    ReachableWebSocket.authReplies = [1011, 1011, 1013, 1011]
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote()

    const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-mixed' }))

    expect(result.result).toBe('ran remotely')
    expect(ReachableWebSocket.instances).toHaveLength(5)
  })

  it('retries one host worker that never becomes ready', async () => {
    vi.stubGlobal('WebSocket', SilentWebSocket)
    const { executeInIsolatedVM } = await loadRemote()

    const running = executeInIsolatedVM({ ...request, requestId: 'req-slow-host' })
    await advanceUntil(() => SilentWebSocket.attempts === 1)
    vi.stubGlobal('WebSocket', ReachableWebSocket)

    expect((await settle(running)).result).toBe('ran remotely')
  })

  it('fails once a retried host worker never becomes ready either', async () => {
    vi.stubGlobal('WebSocket', SilentWebSocket)
    const { executeInIsolatedVM } = await loadRemote()

    const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-never-ready' }))
    const next = await settle(executeInIsolatedVM({ ...request, requestId: 'req-after' }), 100)

    expect(result.error?.isSystemError).toBe(true)
    expect(result.error?.message).toContain(unavailable)
    expect(next.error?.message).toContain(unavailable)
    expect(SilentWebSocket.attempts).toBe(2)
  })

  it('runs executions again once the host is back', async () => {
    vi.stubGlobal('WebSocket', UnreachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote()
    const down = await settle(executeInIsolatedVM({ ...request, requestId: 'req-down' }))
    expect(down.error?.isSystemError).toBe(true)

    vi.stubGlobal('WebSocket', ReachableWebSocket)
    vi.setSystemTime(Date.now() + 5001)
    const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-recovered' }))

    expect(result.error).toBeUndefined()
    expect(result.result).toBe('ran remotely')
  })

  it.each([
    [1012, 'draining'],
    [1013, 'at capacity'],
  ])(
    'keeps an execution waiting while the host turns it away with %i (%s), then runs it',
    async (code) => {
      ReachableWebSocket.authReplies = [code]
      vi.stubGlobal('WebSocket', ReachableWebSocket)
      const { executeInIsolatedVM } = await loadRemote()

      const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-host-busy' }))

      expect(result.error).toBeUndefined()
      expect(result.result).toBe('ran remotely')
      expect(ReachableWebSocket.instances).toHaveLength(2)
    }
  )

  it('fails only an execution too large for the host, keeping its connection for others', async () => {
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote()

    const [cotenant, oversized] = await settle(
      Promise.all([
        executeInIsolatedVM({ ...request, requestId: 'req-cotenant', ownerKey: 'user:other' }),
        executeInIsolatedVM({
          ...request,
          params: { blob: quotesEncodingPast(REMOTE_WORKER_MAX_MESSAGE_BYTES, 1) },
          requestId: 'req-oversized',
        }),
      ])
    )
    const after = await settle(
      executeInIsolatedVM({ ...request, requestId: 'req-after-oversized' })
    )

    expect(oversized.error?.message).toContain('too large for the code sandbox')
    expect(oversized.error?.isSystemError).toBeUndefined()
    expect(cotenant.result).toBe('ran remotely')
    expect(after.result).toBe('ran remotely')
    expect(ReachableWebSocket.instances).toHaveLength(1)
  })

  it('answers a fetch too large for the host with an error, keeping the connection', async () => {
    CallingWebSocket.call = {
      type: 'fetch',
      fetchId: 1,
      requestId: 'req-large-fetch',
      url: 'https://example.com/large',
    }
    vi.stubGlobal('WebSocket', CallingWebSocket)
    const body = quotesEncodingPast(REMOTE_WORKER_MAX_MESSAGE_BYTES, 2)
    const { executeInIsolatedVM } = await loadRemote(
      {},
      {
        secureFetchImpl: async () => ({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Map<string, string>(),
          text: async () => body,
        }),
      }
    )

    const result = await settle(executeInIsolatedVM({ ...request, requestId: 'req-large-fetch' }))

    const response = result.result as { type: string; response: string }
    expect(response.type).toBe('fetchResponse')
    expect(JSON.parse(response.response).error).toContain('too large for the code sandbox')
    expect(ReachableWebSocket.instances).toHaveLength(1)
  })

  it('answers a broker result too large for the host with an error, keeping the connection', async () => {
    CallingWebSocket.call = { type: 'broker', brokerId: 1, brokerName: 'large', argsJson: 'null' }
    vi.stubGlobal('WebSocket', CallingWebSocket)
    const value = quotesEncodingPast(REMOTE_WORKER_MAX_MESSAGE_BYTES, 2)
    const { executeInIsolatedVM } = await loadRemote()

    const result = await settle(
      executeInIsolatedVM(
        {
          ...request,
          requestId: 'req-large-broker',
          task: {
            id: 'large-broker',
            bundles: [],
            bootstrap: '',
            brokers: ['large'],
            finalize: '',
          },
        },
        { brokers: { large: async () => value } }
      )
    )

    const response = result.result as { type: string; error?: string }
    expect(response.type).toBe('brokerResponse')
    expect(response.error).toContain('too large for the code sandbox')
    expect(ReachableWebSocket.instances).toHaveLength(1)
  })

  it('opens more connections as executions overlap, up to the pool size', async () => {
    vi.stubGlobal('WebSocket', HoldingWebSocket)
    const { executeInIsolatedVM } = await loadRemote({
      IVM_POOL_SIZE: '3',
      IVM_MAX_PER_WORKER: '2500',
    })
    const running: Array<ReturnType<typeof executeInIsolatedVM>> = []
    for (let n = 1; n <= 9; n++) {
      running.push(
        executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: `req-overlap-${n}` })
      )
      await advanceUntil(() => HoldingWebSocket.held.length === n)
      await advanceUntil(() =>
        ReachableWebSocket.instances.every(({ readyState }) => readyState === 1)
      )
      await vi.advanceTimersByTimeAsync(50)
    }

    const load = ReachableWebSocket.instances.map(({ executionIds }) => executionIds.length)
    HoldingWebSocket.finish()
    const results = await settle(Promise.all(running))

    expect(load).toHaveLength(3)
    expect(Math.max(...load) - Math.min(...load)).toBeLessThanOrEqual(1)
    expect(results.map(({ result }) => result)).toEqual(Array(9).fill('ran remotely'))
  })

  it('keeps running on its open connection, without hammering the host, while it is full', async () => {
    ReachableWebSocket.authReplies = ['ready', ...Array<number>(20).fill(1013)]
    vi.stubGlobal('WebSocket', HoldingWebSocket)
    const { executeInIsolatedVM } = await loadRemote({
      IVM_POOL_SIZE: '4',
      IVM_MAX_PER_WORKER: '2500',
    })
    const running: Array<ReturnType<typeof executeInIsolatedVM>> = []
    for (let n = 1; n <= 6; n++) {
      running.push(
        executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: `req-full-${n}` })
      )
      await advanceUntil(() => HoldingWebSocket.held.length === n)
      await vi.advanceTimersByTimeAsync(50)
    }
    HoldingWebSocket.finish()
    const results = await settle(Promise.all(running))

    expect(results.map(({ result }) => result)).toEqual(Array(6).fill('ran remotely'))
    expect(ReachableWebSocket.instances).toHaveLength(2)
  })

  it('keeps executions that never overlap on one connection', async () => {
    vi.stubGlobal('WebSocket', ReachableWebSocket)
    const { executeInIsolatedVM } = await loadRemote({ IVM_POOL_SIZE: '4' })

    for (let n = 1; n <= 3; n++) {
      await settle(executeInIsolatedVM({ ...request, requestId: `req-serial-${n}` }))
    }

    expect(ReachableWebSocket.instances).toHaveLength(1)
  })

  it('still retries for new executions after extra connections failed and the open one closed', async () => {
    // The first connection works, its three extras hit a dead host, and so does the next one needed.
    ReachableWebSocket.authReplies = ['ready', 1011, 1011, 1011, 1011]
    vi.stubGlobal('WebSocket', HoldingWebSocket)
    const { executeInIsolatedVM } = await loadRemote({ IVM_POOL_SIZE: '4' })
    const first = executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: 'req-held-0' })
    await advanceUntil(() => HoldingWebSocket.held.length === 1)
    const others = [1, 2, 3].map((n) =>
      executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: `req-held-${n}` })
    )
    await advanceUntil(() => ReachableWebSocket.instances.length === 4)
    await advanceUntil(() => HoldingWebSocket.held.length === 4)
    ReachableWebSocket.instances[0]?.hostClose(1011)
    await settle(Promise.all([first, ...others]))
    HoldingWebSocket.held = []

    const next = executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: 'req-next' })
    await advanceUntil(() => HoldingWebSocket.held.length === 1, 2000)
    HoldingWebSocket.finish()

    expect((await settle(next)).result).toBe('ran remotely')
  })

  it('runs a queued execution when a busy host refuses the extra connection still opening', async () => {
    vi.stubGlobal('WebSocket', HoldingWebSocket)
    const { executeInIsolatedVM } = await loadRemote({ IVM_POOL_SIZE: '4' })
    const held = [executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: 'req-held-0' })]
    await advanceUntil(() => HoldingWebSocket.held.length === 1)
    ReachableWebSocket.authReplies = ['silent', 1011]
    held.push(executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: 'req-held-1' }))
    await advanceUntil(() => ReachableWebSocket.instances.length === 2)
    ReachableWebSocket.instances[0]?.hostClose(1011)
    await settle(Promise.all(held))
    HoldingWebSocket.held = []

    const queued = executeInIsolatedVM({ ...request, timeoutMs: 60_000, requestId: 'req-queued' })
    for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve))
    expect(ReachableWebSocket.instances).toHaveLength(3)
    ReachableWebSocket.instances[1]?.hostClose(1013)
    await advanceUntil(() => HoldingWebSocket.held.length === 1, 3000)
    HoldingWebSocket.finish()

    expect((await settle(queued)).result).toBe('ran remotely')
  })
})
