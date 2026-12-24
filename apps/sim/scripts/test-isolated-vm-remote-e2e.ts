import assert from 'node:assert/strict'
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { createServer as createHttpServer, request } from 'node:http'
import { connect, createServer, type Server, type Socket } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateRandomBytes, generateRandomHex } from '@sim/utils/random'
import type { IsolatedVMExecutionRequest } from '@/lib/execution/isolated-vm'

/**
 * Runs the isolated-vm pool against a real `isolated-vm-host.cjs` over real
 * WebSockets, the topology used when `IVM_REMOTE_WORKER_URL` is set. This process plays the app; the
 * hosts are separate Node processes, reached through a TCP balancer that behaves like the internal
 * ALB in front of them.
 *
 * Usage: bun run apps/sim/scripts/test-isolated-vm-remote-e2e.ts
 * Writes a JSON report to IVM_REMOTE_E2E_REPORT_PATH when set.
 */
const logger = createLogger('IsolatedVMRemoteE2E')
const HOST_SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'lib',
  'execution',
  'isolated-vm-host.cjs'
)
/** Stands in for anything else a host container's environment holds. */
const HOST_ONLY_VALUE = `host-only-${generateRandomHex(8)}`
/** Set on the app only; a remote worker that honors it got its limits from the app. */
const STDOUT_LIMIT_CHARS = 1000
/** The app's remote worker max age (`IVM_REMOTE_WORKER_MAX_AGE_MS`), short so a drain fits a check. */
const WORKER_MAX_AGE_MS = 1000
/** The longest execution the drain check protects. */
const LONG_EXECUTION_MS = 1500
/** Sized the way infra sizes the host's target group: max age + longest execution + margin. */
const DEREGISTRATION_DELAY_MS = WORKER_MAX_AGE_MS + LONG_EXECUTION_MS + 1500
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const startedAt = new Date().toISOString()

const hosts: Host[] = []
let closeBalancer = () => {}
let closeSlowServer = () => {}

interface Host {
  process: ChildProcess
  port: number
  token: string
  exited: Promise<number | null>
  /** Everything the host has logged so far. */
  logs: string[]
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port)
        else reject(new Error('No port assigned'))
      })
    })
  })
}

/**
 * `bun run` puts a `node` shim for Bun first on PATH, and isolated-vm only
 * loads in real Node — the binary the production image runs the host with.
 */
function resolveNodeBinary(): string {
  const candidates = execFileSync('which', ['-a', 'node'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
  const node = candidates.find(
    (candidate) =>
      execFileSync(candidate, ['-p', 'Boolean(process.versions.bun)'], {
        encoding: 'utf8',
      }).trim() === 'false'
  )
  assert(node, 'Real Node.js is required to run the worker host')
  return node
}

const NODE_BINARY = resolveNodeBinary()

function spawnHost(port: number, maxWorkers: number, tokens: { token: string; previous?: string }) {
  const child = spawn(NODE_BINARY, [HOST_SCRIPT], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'test',
      IVM_HOST_TOKEN: tokens.token,
      IVM_HOST_TOKEN_PREVIOUS: tokens.previous,
      IVM_HOST_PORT: String(port),
      IVM_HOST_MAX_WORKERS: String(maxWorkers),
      IVM_HOST_DRAIN_TIMEOUT_MS: '20000',
      SIM_HOST_ONLY_SETTING: HOST_ONLY_VALUE,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group, so cleanup can stop the host and its worker children together.
    detached: true,
  })
  const logs: string[] = []
  const relay = (data: Buffer) => {
    const text = data.toString().trim()
    logs.push(text)
    logger.info(`host:${port} ${text}`)
  }
  child.stdout?.on('data', relay)
  child.stderr?.on('data', relay)
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)))
  return { child, logs, exited }
}

async function startHost(
  maxWorkers: number,
  token = generateRandomHex(32),
  previousToken?: string
): Promise<Host> {
  const port = await freePort()
  const { child, logs, exited } = spawnHost(port, maxWorkers, { token, previous: previousToken })
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`)
      if (response.ok) {
        const host = { process: child, port, token, exited, logs }
        hosts.push(host)
        return host
      }
    } catch {}
    await sleep(100)
  }
  child.kill('SIGKILL')
  throw new Error('Worker host did not become healthy')
}

/**
 * Stands in for the ALB: each new connection goes to the current target, and repointing the target
 * is deregistration, which leaves open connections where they are. Destroying what is still open
 * on a host is the deregistration delay expiring.
 */
interface Balancer {
  port: number
  target: Host
  open(host: Host): number
  routed(host: Host): number
  cut(host: Host): void
  close(): void
}

async function startBalancer(target: Host): Promise<Balancer> {
  const connections = new Map<Host, Set<Socket>>()
  const routedCounts = new Map<Host, number>()
  const server: Server = createServer((client) => {
    const host = balancer.target
    routedCounts.set(host, (routedCounts.get(host) ?? 0) + 1)
    const upstream = connect(host.port, '127.0.0.1')
    const open = connections.get(host) ?? new Set<Socket>()
    connections.set(host, open)
    open.add(upstream)
    const teardown = () => {
      open.delete(upstream)
      client.destroy()
      upstream.destroy()
    }
    client.on('error', teardown)
    client.on('close', teardown)
    upstream.on('error', teardown)
    upstream.on('close', teardown)
    client.pipe(upstream)
    upstream.pipe(client)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert(address && typeof address === 'object')
  const balancer: Balancer = {
    port: address.port,
    target,
    open: (host) => connections.get(host)?.size ?? 0,
    routed: (host) => routedCounts.get(host) ?? 0,
    cut: (host) => {
      for (const socket of connections.get(host) ?? []) socket.destroy()
    },
    close: () => server.close(),
  }
  return balancer
}

/** Sends a bare WebSocket upgrade and returns the HTTP status the host answers with. */
function upgradeStatus(host: Host, options: { path?: string } = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1',
      port: host.port,
      path: options.path ?? '/v1/worker',
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from(generateRandomHex(8)).toString('base64'),
      },
    })
    req.on('upgrade', (res, socket) => {
      socket.destroy()
      resolve(res.statusCode ?? 0)
    })
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })
}

/** A client-to-server text frame header, masked with a zero key so the payload goes as is. */
function maskedTextFrameHeader(payloadBytes: number): Buffer {
  if (payloadBytes < 126) return Buffer.from([0x81, 0x80 | payloadBytes, 0, 0, 0, 0])
  const header = Buffer.alloc(14)
  header[0] = 0x81
  header[1] = 0x80 | 127
  header.writeBigUInt64BE(BigInt(payloadBytes), 2)
  return header
}

/**
 * Upgrades a raw socket, optionally sends `firstFrame`, then declares a 32 MiB frame (under the
 * host's message limit) and streams 1 MiB of it without ever authenticating. Resolves with
 * whether the host closed the connection within a second.
 */
/** Upgrades a raw socket to the worker endpoint, sending `extraHeaders`; resolves once it is accepted. */
async function rawUpgrade(host: Host, extraHeaders: string[] = []): Promise<Socket> {
  const socket = connect(host.port, '127.0.0.1')
  socket.on('error', () => {})
  await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
  const handshake = new Promise<string>((resolve) =>
    socket.once('data', (data: Buffer) => resolve(data.toString()))
  )
  socket.write(
    [
      'GET /v1/worker HTTP/1.1',
      `Host: 127.0.0.1:${host.port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Version: 13',
      `Sec-WebSocket-Key: ${Buffer.from(generateRandomBytes(16)).toString('base64')}`,
      ...extraHeaders,
      '',
      '',
    ].join('\r\n')
  )
  const response = await handshake
  assert.match(response, /^HTTP\/1\.1 101/, `Expected the upgrade to be accepted: ${response}`)
  return socket
}

async function streamUnauthenticated(host: Host, firstFrame?: string): Promise<'closed' | 'open'> {
  const socket = await rawUpgrade(host)
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()))
  if (firstFrame) {
    const payload = Buffer.from(firstFrame)
    socket.write(Buffer.concat([maskedTextFrameHeader(payload.length), payload]))
  }
  socket.write(maskedTextFrameHeader(32 * 1024 * 1024))
  const chunk = Buffer.alloc(64 * 1024)
  for (let sent = 0; sent < 1024 * 1024 && !socket.destroyed; sent += chunk.length) {
    socket.write(chunk)
  }
  const outcome = await Promise.race([
    closed.then(() => 'closed' as const),
    sleep(1000).then(() => 'open' as const),
  ])
  socket.destroy()
  return outcome
}

/**
 * Upgrades a raw socket the way the load balancer forwards one, carrying `forwardedFor`, sends a
 * refused auth frame, and resolves once the host answers with its close frame.
 */
async function refuseThroughBalancer(
  host: Host,
  forwardedFor: string,
  presentedToken: string
): Promise<void> {
  const socket = await rawUpgrade(host, [`X-Forwarded-For: ${forwardedFor}`])
  const payload = Buffer.from(authFrame(presentedToken))
  const closeFrame = new Promise<void>((resolve) => socket.once('data', () => resolve()))
  socket.write(Buffer.concat([maskedTextFrameHeader(payload.length), payload]))
  await closeFrame
  socket.destroy()
}

/** The host's refusal log lines that name `needle`, once at least one has arrived. */
async function refusalLogs(host: Host, needle: string): Promise<string[]> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const lines = host.logs.filter(
      (line) => line.includes('Rejected worker connection') && line.includes(needle)
    )
    if (lines.length > 0) return lines
    await sleep(50)
  }
  return []
}

/** Asserts no log line of `host` contains any of `tokens`. */
function assertNoTokenLogged(host: Host, tokens: string[]) {
  for (const token of tokens) {
    assert(!host.logs.some((line) => line.includes(token)), 'A host log line carries a token')
  }
}

/** Opens a connection and sends `firstFrame`; resolves with the socket once it opens. */
function openSocket(host: Host, firstFrame: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${host.port}/v1/worker`)
    ws.addEventListener('open', () => {
      ws.send(firstFrame)
      resolve(ws)
    })
    ws.addEventListener('error', () => reject(new Error('WebSocket connection failed')))
  })
}

function authFrame(token: string): string {
  return JSON.stringify({ type: 'auth', token, env: {} })
}

/** Opens an authenticated worker connection; resolves once the worker is ready. */
async function openWorker(host: Host): Promise<WebSocket> {
  const ws = await openSocket(host, authFrame(host.token))
  return new Promise((resolve, reject) => {
    ws.addEventListener('message', (event) => {
      if (JSON.parse(String(event.data)).type === 'ready') resolve(ws)
    })
    ws.addEventListener('close', (event) =>
      reject(new Error(`Worker connection closed before ready (code ${event.code})`))
    )
  })
}

function closeCode(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.addEventListener('close', (event) => resolve(event.code)))
}

function childProcessesOf(pid: number): { pid: number; command: string }[] {
  const output = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
  return output.split('\n').flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    if (!match || Number(match[2]) !== pid) return []
    return [{ pid: Number(match[1]), command: match[3] }]
  })
}

function workerPidsOf(pid: number): number[] {
  return childProcessesOf(pid)
    .filter((child) => child.command.includes('isolated-vm-worker.cjs'))
    .map((child) => child.pid)
}

function environmentOf(pid: number): string {
  return execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
}

/** Waits until the host reports no live workers from earlier checks. */
async function waitForNoWorkers(host: Host) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const health = (await (await fetch(`http://127.0.0.1:${host.port}/health`)).json()) as {
      workers: number
    }
    if (health.workers === 0) return
    await sleep(100)
  }
  throw new Error('Host still reports live workers')
}

/** A check that never settles is a failure, reported rather than left hanging. */
const CHECK_DEADLINE_MS = 30_000

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  let deadline: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          timedOut = true
          reject(new Error(`Did not settle within ${CHECK_DEADLINE_MS}ms`))
        }, CHECK_DEADLINE_MS)
      }),
    ])
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info(`PASS ${name}`)
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: getErrorMessage(error),
    })
    logger.error(`FAIL ${name}`, { error: getErrorMessage(error) })
    process.exitCode = 1
    // A check that never settled may still be running against the shared hosts and pool, so
    // later checks would not be independent of it.
    if (timedOut) throw new Error(`Aborting: "${name}" did not settle`)
  } finally {
    clearTimeout(deadline)
  }
}

async function run() {
  const host = await startHost(8)
  const replacement = await startHost(8, host.token)
  const probeHost = await startHost(1)
  const balancer = await startBalancer(host)
  closeBalancer = balancer.close

  process.env.IVM_REMOTE_WORKER_URL = `ws://127.0.0.1:${balancer.port}/v1/worker`
  process.env.IVM_REMOTE_WORKER_TOKEN = host.token
  process.env.IVM_REMOTE_WORKER_MAX_AGE_MS = String(WORKER_MAX_AGE_MS)
  process.env.IVM_MAX_STDOUT_CHARS = String(STDOUT_LIMIT_CHARS)
  // The production queue timeout, so the host-down check proves executions fail fast rather
  // than waiting it out.
  process.env.IVM_QUEUE_TIMEOUT_MS = '300000'
  // One connection, so executions that overlap share it (the oversized-frame check relies on it).
  process.env.IVM_POOL_SIZE = '1'
  const { executeInIsolatedVM } = await import('@/lib/execution/isolated-vm')

  // The isolate has no timers; a slow upstream holds an execution open the way real ones run long.
  // `/hold` answers only when the check releases it, so an inspection never races the execution.
  let onHeld: (release: () => void) => void = () => {}
  const slowServer = createHttpServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://slow')
    if (url.pathname === '/hold') {
      onHeld(() => res.end('done'))
      return
    }
    setTimeout(() => res.end('done'), Number(url.searchParams.get('ms')))
  })
  await new Promise<void>((resolve) => slowServer.listen(0, '127.0.0.1', resolve))
  const slowAddress = slowServer.address()
  assert(slowAddress && typeof slowAddress === 'object')
  closeSlowServer = () => slowServer.close()
  const slowFetch = (ms: number) =>
    `const r = await fetch('http://127.0.0.1:${slowAddress.port}/?ms=${ms}'); return await r.text()`

  const execute = (
    code: string,
    extra: {
      timeoutMs?: number
      signal?: AbortSignal
      task?: IsolatedVMExecutionRequest['task']
      params?: Record<string, unknown>
    } = {}
  ) =>
    executeInIsolatedVM(
      {
        code,
        params: extra.params ?? {},
        envVars: {},
        contextVariables: {},
        timeoutMs: extra.timeoutMs ?? 10000,
        requestId: `e2e-${generateRandomHex(4)}`,
        ownerKey: 'e2e-owner',
        task: extra.task,
      },
      { signal: extra.signal }
    )

  await check('executes code on the remote host', async () => {
    const result = await execute('return 6 * 7')
    assert.equal(result.error, undefined, result.error?.message)
    assert.equal(result.result, 42)
  })

  /** Inspects workers while an execution holds one open, since an idle worker can retire at any time. */
  const whileAWorkerRuns = async (inspect: () => void) => {
    const held = new Promise<() => void>((resolve) => {
      onHeld = resolve
    })
    const running = execute(
      `const r = await fetch('http://127.0.0.1:${slowAddress.port}/hold'); return await r.text()`
    )
    // An execution that fails before its fetch arrives reports its own error, not the deadline.
    const release = await Promise.race([
      held,
      running.then((result) => {
        throw new Error(`Execution ended before it was held: ${result.error?.message}`)
      }),
    ])
    try {
      inspect()
    } finally {
      release()
      const result = await running
      assert.equal(result.result, 'done', result.error?.message)
    }
  }

  await check('runs the worker as a child of the host, never of the app', async () => {
    await whileAWorkerRuns(() => {
      assert(workerPidsOf(host.process.pid ?? -1).length > 0, 'Expected a worker under the host')
      assert.deepEqual(workerPidsOf(process.pid), [], 'The app spawned a local worker')
    })
  })

  await check("enforces the app's limits on the remote worker", async () => {
    const result = await execute("console.log('y'.repeat(5000)); return 1")
    assert.equal(result.result, 1, result.error?.message)
    assert(result.stdout.endsWith('[stdout truncated]\n'), 'stdout was not truncated')
    assert(
      result.stdout.length <= STDOUT_LIMIT_CHARS + '\n[stdout truncated]\n'.length,
      `stdout was ${result.stdout.length} chars; the app limit is ${STDOUT_LIMIT_CHARS}`
    )
  })

  await check("gives the worker neither the host token nor the host's environment", async () => {
    await whileAWorkerRuns(() => {
      const hostWorkers = workerPidsOf(host.process.pid ?? -1)
      assert(hostWorkers.length > 0, 'Expected a worker process under the host')
      for (const pid of hostWorkers) {
        const environment = environmentOf(pid)
        assert(!environment.includes(host.token), 'Worker environment contains the host token')
        assert(!environment.includes('IVM_HOST_TOKEN'), 'Worker environment names the host token')
        assert(
          !environment.includes(HOST_ONLY_VALUE),
          "Worker environment contains the host's variables"
        )
      }
    })
  })

  await check('brokers fetch through the app, the only side with a network client', async () => {
    const marker = generateRandomHex(8)
    const server = createHttpServer((_req, res) => res.end(marker))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert(address && typeof address === 'object')
    try {
      const result = await execute(
        `const r = await fetch('http://127.0.0.1:${address.port}/'); return await r.text()`
      )
      assert.equal(result.result, marker, result.error?.message)
    } finally {
      server.close()
    }
  })

  await check('carries a multi-megabyte result intact', async () => {
    const result = await execute("return 'x'.repeat(5 * 1024 * 1024)")
    assert.equal(result.error, undefined, result.error?.message)
    assert.equal(typeof result.result, 'string')
    assert.equal((result.result as string).length, 5 * 1024 * 1024)
  })

  await check(
    'fails only an execution too large for the host, not others on its connection',
    async () => {
      const neighbour = execute(slowFetch(500))
      await sleep(100)
      const oversized = await execute('return params.blob.length', {
        params: { blob: '"'.repeat(70 * 1024 * 1024) },
      })
      assert.match(oversized.error?.message ?? '', /too large for the code sandbox/)
      assert.notEqual(oversized.error?.isSystemError, true)
      const result = await neighbour
      assert.equal(result.result, 'done', result.error?.message)
    }
  )

  await check(
    'fails only a result too large for the app, not others on its connection',
    async () => {
      // A fresh worker, so the neighbour and the oversized result share its one connection well
      // inside the worker's max age.
      await waitForNoWorkers(host)
      const held = new Promise<() => void>((resolve) => {
        onHeld = resolve
      })
      const neighbour = execute(
        `const r = await fetch('http://127.0.0.1:${slowAddress.port}/hold'); return await r.text()`
      )
      const release = await held
      try {
        const connections = balancer.routed(host)
        // A control character is one byte in the isolate and six once JSON-escaped, so a 24 MB
        // string fits the isolate and still makes a result frame over the 128 MB limit.
        const oversized = await execute("return '\\u0001'.repeat(24 * 1024 * 1024)")
        assert.equal(
          balancer.routed(host),
          connections,
          'The executions did not share a connection'
        )
        assert.match(oversized.error?.message ?? '', /result is too large for the code sandbox/)
        assert.notEqual(oversized.error?.isSystemError, true)
      } finally {
        release()
      }
      const result = await neighbour
      assert.equal(result.result, 'done', result.error?.message)
    }
  )

  await check('enforces the execution timeout', async () => {
    const result = await execute('while (true) {}', { timeoutMs: 500 })
    assert.equal(result.error?.name, 'TimeoutError', result.error?.message)
  })

  await check('cancels an execution and keeps the worker usable', async () => {
    const controller = new AbortController()
    const pending = execute('while (true) {}', { timeoutMs: 30000, signal: controller.signal })
    await sleep(300)
    controller.abort()
    const cancelled = await pending
    assert.equal(cancelled.termination, 'cancelled')
    const next = await execute('return "still alive"')
    assert.equal(next.result, 'still alive', next.error?.message)
  })

  /** A server that never answers, so a fetch to it stays in flight until the app drops it. */
  const stalledServer = async () => {
    let markReached = () => {}
    let markDropped = () => {}
    const reached = new Promise<void>((resolve) => {
      markReached = resolve
    })
    const dropped = new Promise<void>((resolve) => {
      markDropped = resolve
    })
    const server = createHttpServer((req) => {
      req.socket.once('close', markDropped)
      markReached()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert(address && typeof address === 'object')
    return {
      url: `http://127.0.0.1:${address.port}/`,
      reached,
      /** Whether the app closed the request within `withinMs`. */
      droppedSoon: (withinMs = 2000) =>
        Promise.race([dropped.then(() => true), sleep(withinMs).then(() => false)]),
      close: () => {
        server.closeAllConnections()
        server.close()
      },
    }
  }
  type StalledServer = Awaited<ReturnType<typeof stalledServer>>

  const checkFetchDropped = (
    name: string,
    endExecution: (server: StalledServer) => Promise<void>,
    withinMs?: number
  ) =>
    check(name, async () => {
      const server = await stalledServer()
      try {
        await endExecution(server)
        assert(await server.droppedSoon(withinMs), 'The app kept the fetch open')
      } finally {
        server.close()
      }
    })

  await checkFetchDropped(
    'drops the in-flight fetch of an execution the app timed out',
    async (server) => {
      // Started late in the run, so only dropping it at the timeout, not at its own time
      // budget, closes it within the grace period.
      const result = await execute(
        `await fetch('http://127.0.0.1:${slowAddress.port}/?ms=800'); fetch('${server.url}'); await new Promise(() => {})`,
        { timeoutMs: 1000 }
      )
      assert.equal(result.termination, 'timeout', result.error?.message)
    },
    400
  )

  await checkFetchDropped(
    'drops the in-flight fetch of an execution the isolate timed out',
    async (server) => {
      // The isolate's own timeout ends a synchronous spin a second before the pool would.
      const result = await execute(`fetch('${server.url}'); for (;;) {}`, { timeoutMs: 1000 })
      assert.equal(result.termination, 'timeout', result.error?.message)
    },
    400
  )

  await checkFetchDropped('drops the in-flight fetch of a cancelled execution', async (server) => {
    const controller = new AbortController()
    const pending = execute(`await fetch('${server.url}')`, { signal: controller.signal })
    await server.reached
    controller.abort()
    assert.equal((await pending).termination, 'cancelled')
  })

  await checkFetchDropped('drops the in-flight fetch when its worker dies', async (server) => {
    const pending = execute(`await fetch('${server.url}')`)
    await server.reached
    for (const pid of workerPidsOf(host.process.pid ?? -1)) process.kill(pid, 'SIGKILL')
    assert.equal((await pending).error?.isSystemError, true)
  })

  await checkFetchDropped(
    'sends a fetch the script left running, then drops it after the time budget',
    async (server) => {
      const result = await execute(
        `fetch('${server.url}', { method: 'POST', body: 'ping' }); return 1`,
        { timeoutMs: 500 }
      )
      assert.equal(result.result, 1, result.error?.message)
      await server.reached
      assert.equal(
        await server.droppedSoon(300),
        false,
        'The app dropped the fetch as soon as the script returned'
      )
    }
  )

  const runTask = (code: string) =>
    execute(code, {
      task: {
        id: 'e2e-timers',
        bundles: [],
        bootstrap: '',
        brokers: [],
        finalize: 'return new Uint8Array([1])',
      },
    })

  await check('caps the timers a task may hold on the shared worker', async () => {
    const timeouts = await runTask(
      'const f = () => {}; for (let i = 0; i < 200000; i++) setTimeout(f, 60000)'
    )
    assert.match(timeouts.error?.message ?? '', /Too many pending timers/, timeouts.error?.message)
    const intervals = await runTask(
      'const f = () => {}; for (let i = 0; i < 200; i++) setInterval(f, 1000)'
    )
    assert.match(
      intervals.error?.message ?? '',
      /Too many active intervals/,
      intervals.error?.message
    )
    const reused = await runTask(
      'for (let round = 0; round < 3; round++) { const ids = []; for (let i = 0; i < 1000; i++) ids.push(setTimeout(() => {}, 60000)); ids.forEach(clearTimeout); const intervals = []; for (let i = 0; i < 50; i++) intervals.push(setInterval(() => {}, 60000)); intervals.forEach(clearInterval) }'
    )
    assert.equal(reused.error, undefined, reused.error?.message)
  })

  await check('keeps a busy task from queuing interval ticks on the shared worker', async () => {
    const busy = await runTask(
      // utils-lint-allow: runs inside the isolate, where @sim/utils is unavailable
      'let ticks = 0; setInterval(() => { ticks++ }, 1); const end = Date.now() + 500; while (Date.now() < end) {} await new Promise((resolve) => setTimeout(resolve, 0)); if (ticks > 5) throw new Error("queued ticks: " + ticks)'
    )
    assert.equal(busy.error, undefined, busy.error?.message)
    const idle = await runTask(
      // utils-lint-allow: runs inside the isolate, where @sim/utils is unavailable
      'let ticks = 0; setInterval(() => { ticks++ }, 5); await new Promise((resolve) => setTimeout(resolve, 300)); if (ticks < 20) throw new Error("ticks: " + ticks)'
    )
    assert.equal(idle.error, undefined, idle.error?.message)
  })

  await check('rejects a connection with the wrong token', async () => {
    const ws = await openSocket(probeHost, authFrame(generateRandomHex(32)))
    assert.equal(await closeCode(ws), 4401)
  })

  await check('logs where a refused connection came from, never its token', async () => {
    // The load balancer appends the address it saw after whatever the client sent, however long.
    const clientAddress = '203.0.113.7'
    const forwardedFor = `${'198.51.100.1, '.repeat(30)}${clientAddress}`
    const presented = generateRandomHex(32)
    await refuseThroughBalancer(probeHost, forwardedFor, presented)
    const [refusal] = await refusalLogs(probeHost, clientAddress)
    assert(refusal, 'No refusal log names the forwarded client address')
    assert.match(refusal, /"peerAddress":"[^"]+"/)
    assertNoTokenLogged(probeHost, [presented, probeHost.token])
  })

  await check('accepts the previous token while one is being rotated', async () => {
    const previous = generateRandomHex(32)
    const rotating = await startHost(1, generateRandomHex(32), previous)
    const ws = await openWorker({ ...rotating, token: previous })
    ws.close()
    const refused = await openSocket(rotating, authFrame(generateRandomHex(32)))
    assert.equal(await closeCode(refused), 4401)
    const presented = generateRandomHex(32)
    await refuseThroughBalancer(rotating, '203.0.113.9', presented)
    assert((await refusalLogs(rotating, '203.0.113.9')).length > 0, 'No refusal was logged')
    assertNoTokenLogged(rotating, [presented, previous, rotating.token])
    rotating.process.kill('SIGTERM')
  })

  await check('refuses to start with a previous token that is too short', async () => {
    const { child, exited } = spawnHost(await freePort(), 1, {
      token: generateRandomHex(32),
      previous: 'too-short',
    })
    try {
      assert.equal(await Promise.race([exited, sleep(10000).then(() => 'timeout')]), 1)
    } finally {
      if (child.exitCode === null && child.pid) process.kill(-child.pid, 'SIGKILL')
    }
  })

  await check('rejects a connection whose first frame is not authentication', async () => {
    const ws = await openSocket(probeHost, '{"type":"execute","executionId":1}')
    assert.equal(await closeCode(ws), 4401)
  })

  await check('drops a connection that streams a large frame before authenticating', async () => {
    assert.equal(await streamUnauthenticated(probeHost), 'closed', 'The host kept buffering')
    const health = await fetch(`http://127.0.0.1:${probeHost.port}/health`)
    assert.equal(health.status, 200)
  })

  await check('drops a refused connection that ignores the close and keeps sending', async () => {
    const refusedAuth = authFrame(generateRandomHex(32))
    assert.equal(await streamUnauthenticated(probeHost, refusedAuth), 'closed')
  })

  await check('rejects an unparseable request target and keeps serving', async () => {
    assert.equal(await upgradeStatus(probeHost, { path: '//[' }), 400)
    const health = await fetch(`http://127.0.0.1:${probeHost.port}/health`)
    assert.equal(health.status, 200)
  })

  await check('rejects paths other than the worker endpoint', async () => {
    assert.equal(await upgradeStatus(probeHost, { path: '/v0/worker' }), 404)
  })

  await check('closes a connection that sends a frame outside the worker protocol', async () => {
    const ws = await openWorker(probeHost)
    const closed = closeCode(ws)
    ws.send('{"type":"spawn"}')
    assert.equal(await closed, 1007)
  })

  await check('turns away connections beyond the unauthenticated limit as busy', async () => {
    // A one-worker host holds at most four connections awaiting authentication.
    const pending = await Promise.all(Array.from({ length: 4 }, () => rawUpgrade(probeHost)))
    try {
      const overflow = new WebSocket(`ws://127.0.0.1:${probeHost.port}/v1/worker`)
      assert.equal(await closeCode(overflow), 1013)
    } finally {
      for (const socket of pending) socket.destroy()
    }
  })

  await check('turns a connection beyond the worker capacity away as busy', async () => {
    await waitForNoWorkers(probeHost)
    const first = await openWorker(probeHost)
    const second = await openSocket(probeHost, authFrame(probeHost.token))
    assert.equal(await closeCode(second), 1013)
    first.close()
  })

  await check('reports a worker crash as a system error, not a hang', async () => {
    // Held on a fetch first, so the crash hits a running execution rather than a starting worker,
    // which the pool would rightly retry on a fresh connection.
    const held = new Promise<() => void>((resolve) => {
      onHeld = resolve
    })
    const pending = execute(
      `await fetch('http://127.0.0.1:${slowAddress.port}/hold'); while (true) {}`,
      { timeoutMs: 30000 }
    )
    const release = await held
    for (const pid of workerPidsOf(host.process.pid ?? -1)) process.kill(pid, 'SIGKILL')
    const result = await pending
    release()
    assert.equal(result.error?.isSystemError, true, JSON.stringify(result.error))
  })

  // A deploy or scale-in: the balancer stops routing new connections to the host, keeps open ones
  // for the deregistration delay, cuts what is left, and only then is the host sent SIGTERM.
  await check('drains a deregistered host without failing an execution', async () => {
    const longExecution = slowFetch(LONG_EXECUTION_MS)
    const warm = await execute('return 1')
    assert.equal(warm.result, 1, warm.error?.message)
    const runs = [execute(longExecution)]
    await sleep(100)

    balancer.target = replacement
    const deregisteredAt = Date.now()
    // New executions keep arriving until the delay is nearly over, as they do on a busy app.
    while (Date.now() - deregisteredAt < DEREGISTRATION_DELAY_MS - 300) {
      runs.push(execute(longExecution))
      await sleep(200)
    }
    await sleep(Math.max(0, DEREGISTRATION_DELAY_MS - (Date.now() - deregisteredAt)))
    const openAtExpiry = balancer.open(host)
    balancer.cut(host)
    host.process.kill('SIGTERM')

    const results = await Promise.all(runs)
    const failures = results.filter((result) => result.result !== 'done')
    assert.deepEqual(
      failures.map((result) => result.error?.message),
      [],
      `${failures.length} of ${results.length} executions failed across the drain`
    )
    assert.equal(openAtExpiry, 0, 'Connections to the deregistered host outlived its delay')
    assert(balancer.routed(replacement) > 0, 'No execution moved to the replacement host')
    const code = await Promise.race([host.exited, sleep(10000).then(() => 'timeout' as const)])
    assert.notEqual(code, 'timeout', 'The drained host did not exit after SIGTERM')
  })

  await check('finishes in-flight work while draining, then exits', async () => {
    const pending = execute(
      'const end = Date.now() + 1500; while (Date.now() < end) {} return "drained"',
      { timeoutMs: 10000 }
    )
    await sleep(300)
    replacement.process.kill('SIGTERM')
    await sleep(100)
    const readiness = await fetch(`http://127.0.0.1:${replacement.port}/health`)
    assert.equal(readiness.status, 503, 'Readiness must fail while draining')
    const liveness = await fetch(`http://127.0.0.1:${replacement.port}/livez`)
    assert.equal(liveness.status, 200, 'Liveness must hold while draining')
    const result = await pending
    assert.equal(result.result, 'drained', result.error?.message)
    const code = await Promise.race([
      replacement.exited,
      sleep(10000).then(() => 'timeout' as const),
    ])
    assert.notEqual(code, 'timeout', 'Host did not exit after draining')
  })

  await check('fails fast with a system error once the host is gone', async () => {
    assert.notEqual(replacement.process.exitCode, null, 'Precondition: the host has exited')
    const started = Date.now()
    const result = await execute('return 1')
    assert.notEqual(result.result, 1, 'Execution ran without a host — it fell back locally')
    assert.equal(result.error?.isSystemError, true, JSON.stringify(result.error))
    assert(Date.now() - started < 5000, 'Failure waited on the queue instead of failing fast')
    const attempts = balancer.routed(replacement)
    const next = await execute('return 1')
    assert.equal(next.error?.isSystemError, true, JSON.stringify(next.error))
    assert.equal(balancer.routed(replacement), attempts, 'Reconnected to a host known to be down')
  })
}

run()
  .catch((error) => {
    checks.push({ name: 'setup', status: 'failed', durationMs: 0, error: getErrorMessage(error) })
    logger.error('Remote isolated-vm E2E aborted', { error: getErrorMessage(error) })
    process.exitCode = 1
  })
  .finally(async () => {
    closeBalancer()
    closeSlowServer()
    for (const host of hosts) {
      try {
        if (host.process.pid) process.kill(-host.process.pid, 'SIGKILL')
      } catch {}
    }
    const report = {
      suite: 'isolated-vm-remote',
      startedAt,
      finishedAt: new Date().toISOString(),
      status: process.exitCode ? 'failed' : 'passed',
      checks,
    }
    if (process.env.IVM_REMOTE_E2E_REPORT_PATH) {
      await writeFile(
        process.env.IVM_REMOTE_E2E_REPORT_PATH,
        `${JSON.stringify(report, null, 2)}\n`
      )
    }
    logger.info('Remote isolated-vm E2E finished', {
      passed: checks.filter((c) => c.status === 'passed').length,
      failed: checks.filter((c) => c.status === 'failed').length,
    })
    process.exit(process.exitCode ?? 0)
  })
