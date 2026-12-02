import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  SANDBOX_AGENT_HOST_ENV,
  SANDBOX_AGENT_PORT_ENV,
  SANDBOX_AGENT_ROUTES,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
} from './constants'
import { readProcessEvents } from './ndjson'
import type { ProcessEvent, StartProcessRequest } from './schemas'
import { sandboxAgentTokenDigest } from './token'

/** How long a starting agent may take to answer `/healthz`. */
const READY_TIMEOUT_MS = 15_000
const READY_POLL_MS = 50

/**
 * A real agent process on a loopback port, with a private scratch directory as its HOME. Without
 * root the agent runs every identity as the test's own user, so HOME is also the sandbox user's
 * home: relative file paths and `user` processes start there.
 */
export interface TestAgent {
  baseUrl: string
  port: number
  token: string
  /** Scratch directory, also the agent's HOME. Removed by {@link stop}. */
  root: string
  child: ChildProcess
  exited: Promise<number | null>
  /** An authenticated request to the agent. */
  request(route: string, init?: RequestInit): Promise<Response>
  /** `POST /v1/processes` with defaults for every field the test leaves out. */
  startProcess(request: Partial<StartProcessRequest>): Promise<Response>
  /** SIGKILLs the agent and removes its scratch directory. */
  stop(): Promise<void>
}

function randomKey(): string {
  return randomBytes(16).toString('hex')
}

/** A TCP port free on loopback at the moment of the call. */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('no port'))
      )
    })
  })
}

async function waitUntilHealthy(baseUrl: string, exited: Promise<number | null>): Promise<void> {
  let exitCode: number | null | undefined
  void exited.then((code) => {
    exitCode = code
  })
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (exitCode !== undefined) throw new Error(`Sandbox agent exited with ${exitCode}`)
    const healthy = await fetch(`${baseUrl}${SANDBOX_AGENT_ROUTES.healthz}`).then(
      (response) => response.ok,
      () => false
    )
    if (healthy) return
    await delay(READY_POLL_MS)
  }
  throw new Error('Sandbox agent did not become healthy')
}

/**
 * Starts the agent from source with `bun` and waits until `/healthz` answers.
 *
 * @param entry Absolute path of the agent's entry module (`apps/sandbox-agent/src/main.ts`).
 * @param options.env Extra environment for the agent, such as its lifetime deadline.
 */
export async function startTestAgent(
  entry: string,
  options: { env?: Record<string, string> } = {}
): Promise<TestAgent> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'sim-sandbox-agent-')))
  // A root agent runs `user` processes as uid 1000, which must be able to write here too.
  if (process.getuid?.() === 0) chmodSync(root, 0o777)
  const token = randomKey()
  const port = await freePort()
  const child = spawn('bun', [entry], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: root,
      NODE_ENV: process.env.NODE_ENV ?? 'test',
      [SANDBOX_AGENT_TOKEN_SHA256_ENV]: sandboxAgentTokenDigest(token),
      [SANDBOX_AGENT_PORT_ENV]: String(port),
      [SANDBOX_AGENT_HOST_ENV]: '127.0.0.1',
      ...options.env,
    },
    stdio: 'ignore',
  })
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
  const baseUrl = `http://127.0.0.1:${port}`
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    rmSync(root, { recursive: true, force: true })
  }
  try {
    await waitUntilHealthy(baseUrl, exited)
  } catch (error) {
    await stop()
    throw error
  }

  const request = (route: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${route}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...init.headers },
    })

  return {
    baseUrl,
    port,
    token,
    root,
    child,
    exited,
    request,
    startProcess: (body) =>
      request(SANDBOX_AGENT_ROUTES.processes, {
        method: 'POST',
        body: JSON.stringify({
          processKey: randomKey(),
          envs: {},
          user: 'user',
          timeoutMs: 10_000,
          maxOutputBytes: 1024 * 1024,
          ...body,
        }),
      }),
    stop,
  }
}

/** A stored process event: every event but the per-connection heartbeat. */
type TestStreamEvent = Exclude<ProcessEvent, { type: 'heartbeat' }>

/** Reads an NDJSON event stream to its end, dropping heartbeats. */
export async function readEvents(response: Response): Promise<TestStreamEvent[]> {
  if (!response.body) throw new Error('No event stream')
  const events: TestStreamEvent[] = []
  for await (const event of readProcessEvents(response.body)) {
    if (event.type !== 'heartbeat') events.push(event)
  }
  return events
}

/** Concatenated `stdout` data from a list of events. */
export function stdoutOf(events: TestStreamEvent[]): string {
  return events.map((event) => (event.type === 'stdout' ? event.data : '')).join('')
}

/**
 * True while a process with this pid is running. A zombie counts as gone: it has exited and only
 * waits for a parent to reap it, which in a container without an init can be never.
 */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch {
    return false
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z'
  } catch {
    return true
  }
}
