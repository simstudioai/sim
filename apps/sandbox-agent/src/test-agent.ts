import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  NdjsonDecoder,
  type ProcessEvent,
  processEventSchema,
  SANDBOX_AGENT_HOST_ENV,
  SANDBOX_AGENT_PORT_ENV,
  SANDBOX_AGENT_ROUTES,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
  type StartProcessRequest,
} from '@sim/sandbox-agent-protocol'
import { generateId } from '@sim/utils/id'
import { vi } from 'vitest'

const ENTRY = path.resolve(__dirname, 'main.ts')

/** A real agent process on a loopback port, with a private scratch directory as its HOME. */
export interface TestAgent {
  baseUrl: string
  token: string
  /** Scratch directory, also the agent's HOME (where unprivileged `user` processes start). */
  root: string
  child: ChildProcess
  exited: Promise<number | null>
  request(route: string, init?: RequestInit): Promise<Response>
  startProcess(request: Partial<StartProcessRequest>): Promise<Response>
  stop(): Promise<void>
}

async function freePort(): Promise<number> {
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

/** Starts the agent from source with `bun` and waits until `/healthz` answers. */
export async function startTestAgent(options: { env?: Record<string, string> } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'sim-sandbox-agent-')))
  // A root agent runs `user` processes as uid 1000, which must be able to write here too.
  if (process.getuid?.() === 0) chmodSync(root, 0o777)
  const token = generateId()
  const port = await freePort()
  const child = spawn('bun', [ENTRY], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: root,
      [SANDBOX_AGENT_TOKEN_SHA256_ENV]: createHash('sha256').update(token).digest('hex'),
      [SANDBOX_AGENT_PORT_ENV]: String(port),
      [SANDBOX_AGENT_HOST_ENV]: '127.0.0.1',
      ...options.env,
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  })
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
  const baseUrl = `http://127.0.0.1:${port}`
  await vi.waitFor(
    async () => {
      const response = await fetch(`${baseUrl}${SANDBOX_AGENT_ROUTES.healthz}`)
      if (!response.ok) throw new Error('agent not ready')
    },
    { timeout: 15_000, interval: 50 }
  )

  const request = (route: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${route}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...init.headers },
    })

  const agent: TestAgent = {
    baseUrl,
    token,
    root,
    child,
    exited,
    request,
    startProcess: (body) =>
      request(SANDBOX_AGENT_ROUTES.processes, {
        method: 'POST',
        body: JSON.stringify({
          processKey: generateId(),
          envs: {},
          user: 'user',
          timeoutMs: 10_000,
          maxOutputBytes: 1024 * 1024,
          ...body,
        }),
      }),
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
      rmSync(root, { recursive: true, force: true })
    },
  }
  return agent
}

/** A stored process event: every event but the per-connection heartbeat. */
type StreamEvent = Exclude<ProcessEvent, { type: 'heartbeat' }>

/** Reads an NDJSON event stream to its end, dropping heartbeats. */
export async function readEvents(response: Response): Promise<StreamEvent[]> {
  if (!response.body) throw new Error('No event stream')
  const decoder = new NdjsonDecoder()
  const events: StreamEvent[] = []
  for await (const chunk of response.body) {
    for (const value of decoder.push(chunk)) {
      const event = processEventSchema.parse(value)
      if (event.type !== 'heartbeat') events.push(event)
    }
  }
  decoder.finish()
  return events
}

/** Concatenated `stdout` data from a list of events. */
export function stdoutOf(events: StreamEvent[]): string {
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
