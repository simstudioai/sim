import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { randomBytes, randomInt } from 'node:crypto'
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
/** How long {@link stop} keeps sweeping before it reports a process it could not kill. */
const SWEEP_TIMEOUT_MS = 5_000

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
  /**
   * Ends the agent as deleting its pod would: SIGKILLs every process it started (and the process
   * groups they lead), then the agent, then removes its scratch directory. Rejects if a process
   * below the agent survives.
   */
  stop(): Promise<void>
}

function randomKey(): string {
  return randomBytes(16).toString('hex')
}

/**
 * Ports below Linux's ephemeral range (32768 and up), which outgoing connections never take: a
 * port the kernel hands out for `listen(0)` can be taken by another worker's database connection
 * before the agent, a separate process started later, binds it.
 */
const LISTEN_PORT_MIN = 20_000
const LISTEN_PORT_MAX = 32_767
/** The last output the agent wrote before exiting, enough for its error without its whole log. */
const AGENT_STDERR_TAIL_BYTES = 4_096

function bindable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
}

/** Ports already handed out, which stay unbound until their process starts. */
const handedOutPorts = new Set<number>()

/**
 * A loopback TCP port, outside the ephemeral range, free at the moment of the call and never
 * handed out before in this process.
 */
export async function freeListenPort(): Promise<number> {
  for (;;) {
    const port = randomInt(LISTEN_PORT_MIN, LISTEN_PORT_MAX + 1)
    if (handedOutPorts.has(port) || !(await bindable(port))) continue
    handedOutPorts.add(port)
    return port
  }
}

interface ProcessRow {
  pid: number
  ppid: number
  pgid: number
}

/** Every live (non-zombie) process from one `ps` snapshot. */
function listProcesses(): ProcessRow[] {
  const listing = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat='], { encoding: 'utf8' })
  return listing.split('\n').flatMap((line) => {
    const [pid, ppid, pgid, stat] = line.trim().split(/\s+/)
    if (!stat || stat.startsWith('Z')) return []
    return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid) }]
  })
}

function descendantsOf(rootPid: number, processes: ProcessRow[]): ProcessRow[] {
  const found: ProcessRow[] = []
  const pending = [rootPid]
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    for (const row of processes) {
      if (row.ppid !== parent) continue
      found.push(row)
      pending.push(row.pid)
    }
  }
  return found
}

function sigkill(target: number): void {
  try {
    process.kill(target, 'SIGKILL')
  } catch {}
}

/**
 * Pod deletion ends every process in the pod; a bare SIGKILL of the agent would orphan the
 * processes it started, each in its own group, to outlive the test. The agent is frozen first so
 * it cannot start another while the sweep runs, and the sweep is synchronous (each `ps` paces the
 * next pass) so no test code runs against a frozen agent: a request body still uploading to it
 * would otherwise buffer without bound. A process in the agent's own group (the test runner's) is
 * killed alone, never by group. Ends with the agent SIGKILLed.
 */
function killAgentProcessTree(agentPid: number): void {
  try {
    process.kill(agentPid, 'SIGSTOP')
  } catch {
    return
  }
  try {
    const deadline = Date.now() + SWEEP_TIMEOUT_MS
    for (;;) {
      const processes = listProcesses()
      const agentGroup = processes.find((row) => row.pid === agentPid)?.pgid
      const survivors = descendantsOf(agentPid, processes)
      if (survivors.length === 0) return
      if (Date.now() > deadline) {
        throw new Error(
          `Sandbox agent processes survived teardown: ${survivors.map(({ pid }) => pid).join(', ')}`
        )
      }
      for (const { pid, pgid } of survivors) {
        sigkill(agentGroup !== undefined && pgid !== agentGroup && pgid > 1 ? -pgid : pid)
      }
    }
  } finally {
    sigkill(agentPid)
  }
}

async function waitUntilHealthy(
  baseUrl: string,
  exited: Promise<number | null>,
  stderr: () => string
): Promise<void> {
  let exitCode: number | null | undefined
  void exited.then((code) => {
    exitCode = code
  })
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (exitCode !== undefined) {
      throw new Error(`Sandbox agent exited with ${exitCode}: ${stderr().trim() || 'no output'}`)
    }
    const healthy = await fetch(`${baseUrl}${SANDBOX_AGENT_ROUTES.healthz}`, {
      signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    }).then(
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
  const port = await freeListenPort()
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
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderrTail = ''
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-AGENT_STDERR_TAIL_BYTES)
  })
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
  const baseUrl = `http://127.0.0.1:${port}`
  const stop = async () => {
    try {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        killAgentProcessTree(child.pid)
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited
      rmSync(root, { recursive: true, force: true })
    }
  }
  try {
    await waitUntilHealthy(baseUrl, exited, () => stderrTail)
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
