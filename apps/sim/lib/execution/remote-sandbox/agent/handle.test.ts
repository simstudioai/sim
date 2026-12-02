import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SANDBOX_AGENT_HOST_ENV,
  SANDBOX_AGENT_PORT_ENV,
  SANDBOX_AGENT_ROUTES,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
} from '@sim/sandbox-agent-protocol'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CodeLanguage } from '@/lib/execution/languages'
import { isSandboxLaunchIndeterminateError } from '@/lib/execution/non-retryable-error'
import {
  type AgentSandboxConnection,
  createAgentSandboxHandle,
} from '@/lib/execution/remote-sandbox/agent/handle'
import { SessionCliStaleError } from '@/lib/execution/remote-sandbox/session-cli'

/**
 * Drives the handle against the real `sim-sandbox-agent`, started from source with `bun` on a
 * loopback port. Every agent route, the NDJSON stream, and reattachment cross a real HTTP
 * connection; a byte-counting TCP proxy stands in for a network that drops a stream mid-flight.
 */
const AGENT_ENTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../sandbox-agent/src/main.ts'
)

let agent: ChildProcess
let agentPort: number
let home: string
const token = generateId()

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

function connection(overrides: Partial<AgentSandboxConnection> = {}): AgentSandboxConnection {
  return {
    sandboxId: 'sbx-test',
    baseUrl: `http://127.0.0.1:${agentPort}`,
    token,
    expiresAtMs: Date.now() + 60_000,
    userHome: home,
    kill: async () => {},
    ...overrides,
  }
}

/**
 * Forwards to the agent, but cuts a connection as soon as the bytes it relayed back to the client
 * contain `after`, for the first `drops` connections that get that far.
 */
async function startDroppingProxy(options: { drops: number; after: string }) {
  const port = await freePort()
  let remaining = options.drops
  const sockets = new Set<Socket>()
  const server: Server = createServer((client) => {
    const upstream = new Socket()
    sockets.add(client)
    sockets.add(upstream)
    let relayed = ''
    upstream.connect(agentPort, '127.0.0.1')
    client.on('data', (chunk) => upstream.write(chunk))
    upstream.on('data', (chunk: Buffer) => {
      relayed += chunk.toString('latin1')
      client.write(chunk)
      if (remaining > 0 && relayed.includes(options.after)) {
        remaining -= 1
        client.destroy()
        upstream.destroy()
      }
    })
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  })
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
}

beforeAll(async () => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'sim-agent-handle-')))
  agentPort = await freePort()
  agent = spawn('bun', [AGENT_ENTRY], {
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      [SANDBOX_AGENT_TOKEN_SHA256_ENV]: createHash('sha256').update(token).digest('hex'),
      [SANDBOX_AGENT_PORT_ENV]: String(agentPort),
      [SANDBOX_AGENT_HOST_ENV]: '127.0.0.1',
    },
    stdio: 'ignore',
  })
  await vi.waitFor(
    async () => {
      const response = await fetch(`http://127.0.0.1:${agentPort}${SANDBOX_AGENT_ROUTES.healthz}`)
      if (!response.ok) throw new Error('agent not ready')
    },
    { timeout: 15_000, interval: 50 }
  )
}, 30_000)

afterAll(() => {
  agent.kill('SIGKILL')
  rmSync(home, { recursive: true, force: true })
})

describe('runCode over the agent', () => {
  it('runs Python from a home-relative file and removes it afterwards', async () => {
    const sandbox = createAgentSandboxHandle(connection({ language: CodeLanguage.Python }))
    const result = await sandbox.runCode(
      'import json, os\nprint("__SIM_RESULT__=" + json.dumps({"cwd": os.getcwd(), "v": os.environ["MINE"]}))',
      { timeoutMs: 20_000, envs: { MINE: 'set' } }
    )
    expect(result.error).toBeUndefined()
    const marker = result.stdout.trim().split('\n').at(-1) ?? ''
    expect(JSON.parse(marker.slice('__SIM_RESULT__='.length))).toEqual({ cwd: home, v: 'set' })
    expect(readdirSync(home).filter((name) => name.startsWith('.sim-function-'))).toEqual([])
  })

  it('runs JavaScript through the CommonJS preload with require and runtime bindings', async () => {
    const sandbox = createAgentSandboxHandle(connection({ language: CodeLanguage.JavaScript }))
    const result = await sandbox.runCode(
      'const os = require("node:os")\nconsole.log("__SIM_RESULT__=" + JSON.stringify({ binding: globalThis.__simBinding, eol: os.EOL }))',
      { timeoutMs: 20_000, javascriptPreload: 'globalThis.__simBinding = 42' }
    )
    expect(result.error).toBeUndefined()
    expect(result.stdout).toContain('__SIM_RESULT__={"binding":42,"eol":"\\n"}')
  })

  it('reports a Python exception in the shared error shape', async () => {
    const sandbox = createAgentSandboxHandle(connection({ language: CodeLanguage.Python }))
    const result = await sandbox.runCode('raise ValueError("boom")', { timeoutMs: 20_000 })
    expect(result.error).toMatchObject({ name: 'ValueError', value: 'boom' })
    expect(result.error?.traceback).toContain('Traceback')
  })

  it('reports a timeout as timedOut rather than an error', async () => {
    const sandbox = createAgentSandboxHandle(connection({ language: CodeLanguage.Python }))
    const result = await sandbox.runCode('import time\ntime.sleep(60)', { timeoutMs: 1_000 })
    expect(result.timedOut).toBe(true)
    expect(result.error).toBeUndefined()
  })

  it('fails with the process output limit when code prints past its budget', async () => {
    const sandbox = createAgentSandboxHandle(connection({ language: CodeLanguage.Python }))
    await expect(
      sandbox.runCode('while True: print("x" * 1000)', {
        timeoutMs: 20_000,
        maxOutputBytes: 10_000,
      })
    ).rejects.toMatchObject({ code: 'sandbox_output_limit_exceeded', outputKind: 'process' })
  })
})

describe('at-most-once commands over a failing network', () => {
  it('reattaches after the stream drops mid-run and runs the command exactly once', async () => {
    const proxy = await startDroppingProxy({ drops: 1, after: '"type":"started"' })
    try {
      const marker = path.join(home, `runs-${generateId()}`)
      const sandbox = createAgentSandboxHandle(connection({ baseUrl: proxy.baseUrl }))
      const result = await sandbox.runCommand(
        `echo run >> ${marker}; sleep 0.5; echo first; sleep 0.5; echo second`,
        { timeoutMs: 20_000, atMostOnce: true }
      )
      expect(result).toMatchObject({ exitCode: 0, stdout: 'first\nsecond\n' })
      expect(readFileSync(marker, 'utf8')).toBe('run\n')
    } finally {
      await proxy.close()
    }
  })

  it('fails indeterminate, never rerunning, when the outcome cannot be observed', async () => {
    const proxy = await startDroppingProxy({ drops: 1_000, after: 'HTTP/1.1' })
    try {
      const marker = path.join(home, `runs-${generateId()}`)
      const sandbox = createAgentSandboxHandle(connection({ baseUrl: proxy.baseUrl }))
      const outcome = await sandbox
        .runCommand(`echo run >> ${marker}; sleep 2`, { timeoutMs: 20_000, atMostOnce: true })
        .catch((error: unknown) => error)
      expect(isSandboxLaunchIndeterminateError(outcome)).toBe(true)
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true))
      expect(readFileSync(marker, 'utf8')).toBe('run\n')
    } finally {
      await proxy.close()
    }
  })
})

describe('files over the agent', () => {
  it('round-trips buffered and streamed files and lists them relative to the directory', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const directory = path.join(home, `out-${generateId()}`)
    await sandbox.writeFile(path.join(directory, 'a.txt'), 'alpha')
    await sandbox.writeFileStream(
      path.join(directory, 'nested', 'b.bin'),
      new Blob([new Uint8Array([0, 1, 2, 255])]).stream(),
      { signal: AbortSignal.timeout(10_000) }
    )

    expect(await sandbox.readFile(path.join(directory, 'a.txt'))).toBe('alpha')
    const binary = await sandbox.readFileWithLimit(path.join(directory, 'nested', 'b.bin'), {
      maxBytes: 4,
      encoding: 'base64',
    })
    expect(binary).toEqual({
      content: Buffer.from([0, 1, 2, 255]).toString('base64'),
      byteLength: 4,
    })
    const stream = await sandbox.readFileStream(path.join(directory, 'a.txt'), {
      signal: AbortSignal.timeout(10_000),
    })
    expect(await new Response(stream).text()).toBe('alpha')

    const entries = await sandbox.listFiles(directory, { depth: 2 })
    expect(entries.map((entry) => [entry.relativePath, entry.kind]).sort()).toEqual([
      ['a.txt', 'file'],
      ['nested', 'directory'],
      ['nested/b.bin', 'file'],
    ])
  })

  it('refuses a file over the read limit and a directory read as a file', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const target = path.join(home, `large-${generateId()}`)
    await sandbox.writeFile(target, 'x'.repeat(100))
    await expect(
      sandbox.readFileWithLimit(target, { maxBytes: 10, encoding: 'utf8' })
    ).rejects.toMatchObject({ code: 'sandbox_output_limit_exceeded' })
    await expect(sandbox.getFileSize(home)).rejects.toMatchObject({
      code: 'sandbox_output_file_invalid',
    })
  })
})

describe('session semantics', () => {
  it('extends the agent lifetime without shortening it and reports the window it covers', async () => {
    const sandbox = createAgentSandboxHandle(connection({ session: true, expiresAtMs: Date.now() }))
    expect(sandbox.verifiesCliAtLaunch).toBe(true)
    expect(sandbox.outlives?.(60_000, Date.now())).toBe(false)
    await sandbox.extendLifetime?.(3_600_000)
    expect(sandbox.outlives?.(3_000_000, Date.now())).toBe(true)
  })

  it('omits lifetime control from a one-shot sandbox', () => {
    const sandbox = createAgentSandboxHandle(connection())
    expect(sandbox.extendLifetime).toBeUndefined()
    expect(sandbox.verifiesCliAtLaunch).toBe(false)
  })

  it('refuses a command whose CLI is stale, running nothing', async () => {
    const sandbox = createAgentSandboxHandle(connection({ session: true }))
    const cli = path.join(home, `cli-${generateId()}`)
    const marker = path.join(home, `ran-${generateId()}`)
    await sandbox.writeFile(cli, 'current')
    await expect(
      sandbox.runCommand(`touch ${marker}`, {
        timeoutMs: 10_000,
        verifyCli: { path: cli, artifacts: { [cli]: '0'.repeat(64) } },
      })
    ).rejects.toBeInstanceOf(SessionCliStaleError)
    expect(existsSync(marker)).toBe(false)
  })
})
