import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { type AddressInfo, createServer, type Server, Socket } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { SANDBOX_AGENT_EXPIRES_AT_ENV, SANDBOX_AGENT_USER } from '@sim/sandbox-agent-protocol'
import { isAlive, startTestAgent, type TestAgent } from '@sim/sandbox-agent-protocol/testing'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CodeLanguage } from '@/lib/execution/languages'
import { isSandboxLaunchIndeterminateError } from '@/lib/execution/non-retryable-error'
import { SandboxAgentClient } from '@/lib/execution/remote-sandbox/agent/client'
import {
  type AgentSandboxConnection,
  createAgentSandboxHandle,
} from '@/lib/execution/remote-sandbox/agent/handle'
import { observeSandboxExecution } from '@/lib/execution/remote-sandbox/observer'
import {
  SessionCliStaleError,
  SessionCliVerificationError,
} from '@/lib/execution/remote-sandbox/session-cli'
import type { SessionProcessIdentity } from '@/lib/execution/remote-sandbox/session-process'

/**
 * Drives the handle against the real `sim-sandbox-agent`, started from source with `bun` on a
 * loopback port. Every agent route, the NDJSON stream, and reattachment cross a real HTTP
 * connection; byte-level TCP proxies stand in for a network that drops or alters traffic.
 * Needs `bun`, `python3` and `node` on PATH; the descendant-cleanup cases need Linux `/proc`.
 */
const AGENT_ENTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../sandbox-agent/src/main.ts'
)

let agent: TestAgent

function connection(overrides: Partial<AgentSandboxConnection> = {}): AgentSandboxConnection {
  return {
    sandboxId: 'sbx-test',
    baseUrl: agent.baseUrl,
    token: agent.token,
    expiresAtMs: Date.now() + 600_000,
    kill: async () => {},
    ...overrides,
  }
}

/**
 * Forwards to the agent, rewriting what the agent sends back: `transform` sees each
 * response chunk (latin1) and returns what to relay, or null to cut the connection there.
 */
async function startProxy(transform: (chunk: string, connection: number) => string | null) {
  const sockets = new Set<Socket>()
  let connections = 0
  const server: Server = createServer((client) => {
    const upstream = new Socket()
    const index = connections++
    sockets.add(client)
    sockets.add(upstream)
    upstream.connect(agent.port, '127.0.0.1')
    client.on('data', (chunk) => upstream.write(chunk))
    upstream.on('data', (chunk: Buffer) => {
      const relayed = transform(chunk.toString('latin1'), index)
      if (relayed === null) {
        client.destroy()
        upstream.destroy()
        return
      }
      client.write(Buffer.from(relayed, 'latin1'))
    })
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
}

/** A proxy that cuts the first `drops` responses as soon as they contain `after`. */
function startDroppingProxy(options: { drops: number; after: string }) {
  let remaining = options.drops
  const seen = new Map<number, string>()
  return startProxy((chunk, index) => {
    const relayed = (seen.get(index) ?? '') + chunk
    seen.set(index, relayed)
    if (remaining > 0 && relayed.includes(options.after)) {
      remaining -= 1
      return null
    }
    return chunk
  })
}

beforeAll(async () => {
  agent = await startTestAgent(AGENT_ENTRY)
}, 30_000)

afterAll(async () => {
  await agent.stop()
})

describe('runCode over the agent', () => {
  it('runs Python from a home-relative file, which a session sandbox removes afterwards', async () => {
    const sandbox = createAgentSandboxHandle(
      connection({ language: CodeLanguage.Python, sessionKey: 'session-a' })
    )
    // Relative paths resolve against the identity's home: the agent's own HOME when it runs
    // unprivileged, the sandbox user's when it runs as root. Not a login shell's $HOME, which the
    // host's profile may reset.
    const home = process.getuid?.() === 0 ? SANDBOX_AGENT_USER.home : agent.root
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

  it('fails with the enforced process output limit when code prints past its budget', async () => {
    const sandbox = createAgentSandboxHandle(connection({ language: CodeLanguage.Python }))
    await expect(
      sandbox.runCode('while True: print("x" * 1000)', {
        timeoutMs: 20_000,
        maxOutputBytes: 10_000,
      })
    ).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      outputKind: 'process',
      limitBytes: 10_000,
    })
  })
})

describe('commands over the agent', () => {
  it('runs in a login shell and still honours the caller PATH', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const result = await sandbox.runCommand(
      'shopt -q login_shell && echo login; echo "$PATH"; env | grep -c __SIM_COMMAND_PATH',
      { timeoutMs: 10_000, envs: { PATH: `/custom/bin:${process.env.PATH ?? '/usr/bin:/bin'}` } }
    )
    const [shell, pathLine, aliasCount] = result.stdout.trim().split('\n')
    expect(shell).toBe('login')
    expect(pathLine.startsWith('/custom/bin:')).toBe(true)
    expect(aliasCount).toBe('0')
  })

  it('streams output to callbacks while keeping only a tail', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const seen: string[] = []
    const errors: string[] = []
    const result = await sandbox.runCommand('echo out; echo err >&2', {
      timeoutMs: 10_000,
      onStdout: (chunk) => seen.push(chunk),
      onStderr: (chunk) => errors.push(chunk),
    })
    expect(seen.join('')).toBe('out\n')
    expect(errors.join('')).toBe('err\n')
    expect(result).toMatchObject({ stdout: 'out\n', stderr: 'err\n', exitCode: 0 })
  })

  it('fails with the error an output callback throws and stops the command', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const pidFile = path.join(agent.root, `pid-${generateId()}`)
    const consumerFailure = new Error('consumer gone')
    const run = sandbox.runCommand(`echo $$ > ${pidFile}; echo out; exec sleep 30`, {
      timeoutMs: 60_000,
      onStdout: () => {
        throw consumerFailure
      },
    })
    await expect(run).rejects.toBe(consumerFailure)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 10_000 })
  })

  it('refuses an unsafe environment name before contacting the agent', async () => {
    const sandbox = createAgentSandboxHandle(connection({ baseUrl: 'http://127.0.0.1:9' }))
    await expect(
      sandbox.runCommand('true', { timeoutMs: 1_000, envs: { 'BAD-NAME': '1' } })
    ).rejects.toThrow('Sandbox environment variable names must start with a letter')
  })

  it('stops the process group when the caller aborts', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const pidFile = path.join(agent.root, `pid-${generateId()}`)
    const controller = new AbortController()
    const run = sandbox.runCommand(`echo $$ > ${pidFile}; exec sleep 30`, {
      timeoutMs: 60_000,
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 10_000 })
    const pid = Number(readFileSync(pidFile, 'utf8'))
    controller.abort(new DOMException('user', 'AbortError'))
    await expect(run).rejects.toMatchObject({ name: 'AbortError', message: 'user' })
    await vi.waitFor(() => expect(isAlive(pid)).toBe(false), { timeout: 10_000 })
  })

  it.skipIf(process.getuid?.() !== 0)(
    `runs rootUser commands as root and others as the sandbox user${process.getuid?.() === 0 ? '' : ` [skipped: an unprivileged agent cannot switch users; this run is uid ${process.getuid?.()}]`}`,
    async () => {
      const sandbox = createAgentSandboxHandle(connection())
      const asRoot = await sandbox.runCommand('id -u', { timeoutMs: 10_000, rootUser: true })
      const asUser = await sandbox.runCommand('id -u', { timeoutMs: 10_000 })
      // A host that already has the account keeps its uid, so compare with the account's own.
      const sandboxUid = await sandbox.runCommand(`id -u ${SANDBOX_AGENT_USER.name}`, {
        timeoutMs: 10_000,
        rootUser: true,
      })
      expect(asRoot.stdout.trim()).toBe('0')
      expect(asUser.stdout.trim()).toBe(sandboxUid.stdout.trim())
      expect(asUser.stdout.trim()).not.toBe('0')
    }
  )
})

describe('at-most-once commands over a failing network', () => {
  it('reattaches after the stream drops mid-run and runs the command exactly once', async () => {
    const proxy = await startDroppingProxy({ drops: 1, after: '"type":"started"' })
    try {
      const marker = path.join(agent.root, `runs-${generateId()}`)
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
      const marker = path.join(agent.root, `runs-${generateId()}`)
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

  it('treats an unrecognized error status on start as indeterminate, not as a refusal', async () => {
    const server = createHttpServer((_, response) => {
      response.writeHead(502, { 'Content-Type': 'text/html' })
      response.end('<html>bad gateway</html>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    try {
      const sandbox = createAgentSandboxHandle(connection({ baseUrl: `http://127.0.0.1:${port}` }))
      const outcome = await sandbox
        .runCommand('true', { timeoutMs: 1_000, atMostOnce: true })
        .catch((error: unknown) => error)
      expect(isSandboxLaunchIndeterminateError(outcome)).toBe(true)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('files over the agent', () => {
  it('round-trips buffered and streamed files and lists them relative to the directory', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const directory = path.join(agent.root, `out-${generateId()}`)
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

  it('normalizes an absolute path with parent segments, as E2B accepts it', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const name = `dotted-${generateId()}`
    await sandbox.writeFile(`${agent.root}/sub/../${name}`, 'normalized')
    expect(readFileSync(path.join(agent.root, name), 'utf8')).toBe('normalized')
  })

  it('refuses a file over the read limit and a directory read as a file', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const target = path.join(agent.root, `large-${generateId()}`)
    await sandbox.writeFile(target, 'x'.repeat(100))
    await expect(
      sandbox.readFileWithLimit(target, { maxBytes: 10, encoding: 'utf8' })
    ).rejects.toMatchObject({ code: 'sandbox_output_limit_exceeded' })
    await expect(sandbox.getFileSize(agent.root)).rejects.toMatchObject({
      code: 'sandbox_output_file_invalid',
    })
  })

  it('fails a read whose body ends short of the size the agent declared', async () => {
    const proxy = await startProxy((chunk) =>
      chunk.replace(/(X-Sim-File-Size|x-sim-file-size): 5\r\n/, '$1: 9\r\n')
    )
    try {
      const target = path.join(agent.root, `short-${generateId()}`)
      const sandbox = createAgentSandboxHandle(connection({ baseUrl: proxy.baseUrl }))
      await sandbox.writeFile(target, 'hello')
      const stream = await sandbox.readFileStream(target, { signal: AbortSignal.timeout(10_000) })
      await expect(new Response(stream).text()).rejects.toThrow('truncated')
    } finally {
      await proxy.close()
    }
  })

  it.each([
    ['absent', ''],
    ['blank', '$1: \r\n'],
    ['hexadecimal', '$1: 0x5\r\n'],
    ['fractional', '$1: 5.0\r\n'],
  ])('refuses a read whose declared size is %s', async (_label, replacement) => {
    const proxy = await startProxy((chunk) =>
      chunk.replace(/(X-Sim-File-Size|x-sim-file-size): 5\r\n/, replacement)
    )
    try {
      const target = path.join(agent.root, `undeclared-${generateId()}`)
      const sandbox = createAgentSandboxHandle(connection({ baseUrl: proxy.baseUrl }))
      await sandbox.writeFile(target, 'hello')
      await expect(
        sandbox.readFileStream(target, { signal: AbortSignal.timeout(10_000) })
      ).rejects.toThrow('missing its size')
    } finally {
      await proxy.close()
    }
  })

  it('aborts a streamed upload without leaving a partial file', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const target = path.join(agent.root, `aborted-${generateId()}`)
    const controller = new AbortController()
    let sent = 0
    const stalled = new ReadableStream<Uint8Array>({
      async pull(stream) {
        sent += 1
        if (sent <= 3) {
          stream.enqueue(new Uint8Array(64 * 1024))
          return
        }
        // The upload is mid-body when the caller gives up; the source never finishes.
        controller.abort(new DOMException('user', 'AbortError'))
        await new Promise(() => {})
      },
    })
    await expect(
      sandbox.writeFileStream(target, stalled, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(existsSync(target)).toBe(false)
    await sandbox.writeFile(`${target}-after`, 'still serving')
  })

  it('cancels a streamed read without disturbing later requests', async () => {
    const sandbox = createAgentSandboxHandle(connection())
    const target = path.join(agent.root, `cancelled-${generateId()}`)
    await sandbox.writeFile(target, 'y'.repeat(4 * 1024 * 1024))
    const stream = await sandbox.readFileStream(target, { signal: AbortSignal.timeout(10_000) })
    const reader = stream.getReader()
    await reader.read()
    await reader.cancel()
    expect(await sandbox.getFileSize(target)).toBe(4 * 1024 * 1024)
  })
})

describe('session semantics', () => {
  it('extends the agent lifetime by duration and reports the window it covers', async () => {
    const sandbox = createAgentSandboxHandle(
      connection({ sessionKey: 'session-a', expiresAtMs: Date.now() })
    )
    expect(sandbox.verifiesCliAtLaunch).toBe(true)
    expect(sandbox.outlives?.(60_000, Date.now())).toBe(false)
    await sandbox.extendLifetime?.(3_600_000)
    expect(sandbox.outlives?.(3_000_000, Date.now())).toBe(true)
  })

  it('refuses a command whose CLI is stale, running nothing', async () => {
    const sandbox = createAgentSandboxHandle(connection({ sessionKey: 'session-a' }))
    const cli = path.join(agent.root, `cli-${generateId()}`)
    const marker = path.join(agent.root, `ran-${generateId()}`)
    await sandbox.writeFile(cli, 'current')
    await expect(
      sandbox.runCommand(`touch ${marker}`, {
        timeoutMs: 10_000,
        verifyCli: { path: cli, artifacts: { [cli]: '0'.repeat(64) } },
      })
    ).rejects.toBeInstanceOf(SessionCliStaleError)
    expect(existsSync(marker)).toBe(false)
  })

  it('reports a CLI check that cannot complete as a verification failure', async () => {
    const sandbox = createAgentSandboxHandle(connection({ sessionKey: 'session-a' }))
    const directory = path.join(agent.root, `locked-${generateId()}`)
    const cli = path.join(directory, 'sim-9')
    await sandbox.writeFile(cli, 'release')
    chmodSync(directory, 0o555)
    try {
      const digest = createHash('sha256').update('release').digest('hex')
      await expect(
        sandbox.runCommand('true', {
          timeoutMs: 10_000,
          verifyCli: { path: cli, artifacts: { [cli]: digest } },
        })
      ).rejects.toBeInstanceOf(SessionCliVerificationError)
    } finally {
      chmodSync(directory, 0o755)
    }
  })

  it("returns timedOut when a session caller's own deadline stops the command", async () => {
    const sandbox = createAgentSandboxHandle(connection({ sessionKey: 'session-a' }))
    const deadline = new AbortController()
    const run = sandbox.runCommand('sleep 30', { timeoutMs: 60_000, signal: deadline.signal })
    // The execution-limits timeout reason, as a workflow's deadline aborts with it.
    setTimeout(() => deadline.abort(new DOMException('timeout', 'AbortError')), 500)
    const result = await run
    expect(result).toMatchObject({ exitCode: 124, timedOut: true })
  })

  it('claims each session command before launch and settles it after, as E2B does', async () => {
    const sandbox = createAgentSandboxHandle(connection({ sessionKey: 'session-claims' }))
    const claimProcess = vi.fn(async (_process: SessionProcessIdentity) => {})
    const settleProcess = vi.fn(async () => {})
    const unsettled = vi.fn()
    await observeSandboxExecution({ hold: () => {}, unsettled, claimProcess, settleProcess }, () =>
      sandbox.runCommand('echo ok', { timeoutMs: 10_000 })
    )
    expect(claimProcess).toHaveBeenCalledWith({
      id: expect.any(String),
      sandboxId: 'sbx-test',
      sessionKey: 'session-claims',
    })
    expect(settleProcess).toHaveBeenCalledWith(claimProcess.mock.calls[0][0].id)
    expect(unsettled).not.toHaveBeenCalled()
  })

  it.skipIf(!existsSync('/proc'))(
    `kills a session command's background and setsid descendants before returning${existsSync('/proc') ? '' : ' [skipped: needs /proc (Linux) to find escaped descendants]'}`,
    async () => {
      const sandbox = createAgentSandboxHandle(connection({ sessionKey: 'session-a' }))
      const pidFile = path.join(agent.root, `descendants-${generateId()}`)
      await sandbox.runCommand(
        `sleep 600 & echo $! >> ${pidFile}; setsid sleep 600 & echo $! >> ${pidFile}; sleep 0.3`,
        { timeoutMs: 10_000 }
      )
      const pids = readFileSync(pidFile, 'utf8').trim().split('\n').map(Number)
      expect(pids).toHaveLength(2)
      await vi.waitFor(() => expect(pids.filter(isAlive)).toEqual([]), { timeout: 5_000 })
    }
  )
})

describe('sandbox lifetime', () => {
  it('reports a command the lifetime ends as a provider limit, as E2B does', async () => {
    const expiring = await startTestAgent(AGENT_ENTRY, {
      env: { [SANDBOX_AGENT_EXPIRES_AT_ENV]: String(Date.now() + 3_000) },
    })
    try {
      const sandbox = createAgentSandboxHandle({
        sandboxId: 'sbx-expiring',
        baseUrl: expiring.baseUrl,
        token: expiring.token,
        language: CodeLanguage.Python,
        expiresAtMs: Date.now() + 3_000,
        kill: async () => {},
      })
      const result = await sandbox.runCode('import time\ntime.sleep(60)', { timeoutMs: 60_000 })
      expect(result).toMatchObject({
        providerFailure: 'provider_limit',
        error: { name: 'SandboxLifetimeLimitError' },
      })
    } finally {
      await expiring.stop()
    }
  })

  it('reports a launch the lifetime cancels before it starts as a provider limit', async () => {
    // The agent's answer to a start still in its CLI check when the sandbox's lifetime runs out.
    const server = createHttpServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      response.end(`${JSON.stringify({ type: 'rejected', seq: 0, reason: 'cancelled' })}\n`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const sandbox = createAgentSandboxHandle(
        connection({ baseUrl: `http://127.0.0.1:${port}`, expiresAtMs: Date.now() - 1 })
      )
      const result = await sandbox.runCommand('true', { timeoutMs: 10_000 })
      expect(result).toMatchObject({ providerFailure: 'provider_limit' })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('agent client', () => {
  it('surfaces a cancellation that lands while an error response is still arriving', async () => {
    // Sends an error status, then holds the body open, as a slow agent or network would.
    const server = createHttpServer((_request, response) => {
      response.writeHead(500, { 'Content-Type': 'application/json' })
      response.write('{"error":')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      const client = new SandboxAgentClient(`http://127.0.0.1:${port}`, 'token')
      const controller = new AbortController()
      const reason = new Error('caller stopped')
      setTimeout(() => controller.abort(reason), 200)
      await expect(client.request('/v1/files', { signal: controller.signal })).rejects.toBe(reason)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

/** A loopback HTTP server standing in for a broken or hostile agent; `close` drops its sockets. */
async function startFakeAgent(
  handle: (request: IncomingMessage, response: ServerResponse) => void
) {
  const server = createHttpServer(handle)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

describe('agent responses are not trusted', () => {
  it('refuses a redirect instead of following it with the bearer token', async () => {
    const authorizations: (string | undefined)[] = []
    const elsewhere = await startFakeAgent((request, response) => {
      authorizations.push(request.headers.authorization)
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"remainingMs":1}')
    })
    const redirecting = await startFakeAgent((_request, response) => {
      response.writeHead(307, { Location: `${elsewhere.baseUrl}/v1/lifetime` }).end()
    })
    try {
      const client = new SandboxAgentClient(redirecting.baseUrl, 'secret-token')
      await expect(client.remainingLifetimeMs()).rejects.toThrow()
      expect(authorizations).toEqual([])
    } finally {
      await Promise.all([redirecting.close(), elsewhere.close()])
    }
  })

  it('refuses an error body past its cap rather than reading it whole', async () => {
    // A well-formed protocol error, padded past the 1 MiB cap on error bodies.
    const body = JSON.stringify({
      error: { code: 'not_found', message: 'x'.repeat(2 * 1024 * 1024) },
    })
    const server = await startFakeAgent((_request, response) => {
      response.writeHead(404, { 'Content-Type': 'application/json' }).end(body)
    })
    try {
      const client = new SandboxAgentClient(server.baseUrl, 'token')
      const error = await client.request('/v1/files/stat').catch((caught: unknown) => caught)
      expect(error).toMatchObject({ status: 404, code: 'unknown' })
    } finally {
      await server.close()
    }
  })

  it('refuses a listing past its cap', async () => {
    const entry = { path: `/home/user/${'a'.repeat(1000)}`, kind: 'file', size: 1 }
    const body = JSON.stringify({ entries: Array.from({ length: 17_000 }, () => entry) })
    const server = await startFakeAgent((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(body)
    })
    try {
      const sandbox = createAgentSandboxHandle(connection({ baseUrl: server.baseUrl }))
      await expect(sandbox.listFiles('/home/user')).rejects.toThrow(/exceeds|limit/i)
    } finally {
      await server.close()
    }
  })

  it('refuses a health answer past its cap as not an agent', async () => {
    const server = await startFakeAgent((_request, response) => {
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ ok: true, protocol: 1, agentVersion: 'x'.repeat(2 * 1024 * 1024) }))
    })
    try {
      const client = new SandboxAgentClient(server.baseUrl, 'token')
      await expect(client.checkHealth(AbortSignal.timeout(5_000), 5_000)).resolves.toBe(false)
    } finally {
      await server.close()
    }
  })
})

describe('agent streams', () => {
  it('bounds only the wait for response headers, never a slow stream body', async () => {
    const server = await startFakeAgent((request, response) => {
      if (request.url === '/silent') return
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      response.write('{"type":"heartbeat"}\n')
      setTimeout(() => response.end('{"type":"heartbeat"}\n'), 600)
    })
    try {
      const client = new SandboxAgentClient(server.baseUrl, 'token')
      const startedAtMs = Date.now()
      await expect(
        client.request('/silent', { timeout: false, headersTimeoutMs: 200 })
      ).rejects.toThrow()
      expect(Date.now() - startedAtMs).toBeLessThan(5_000)
      const slow = await client.request('/slow', { timeout: false, headersTimeoutMs: 200 })
      expect(await slow.text()).toBe('{"type":"heartbeat"}\n{"type":"heartbeat"}\n')
    } finally {
      await server.close()
    }
  })

  it('bounds reading the error body of a streaming request', async () => {
    const server = await startFakeAgent((_request, response) => {
      response.writeHead(500, { 'Content-Type': 'application/json' })
      response.write('{"error":')
    })
    try {
      const client = new SandboxAgentClient(server.baseUrl, 'token')
      const startedAtMs = Date.now()
      await expect(
        client.request('/stalled-error', { timeout: false, headersTimeoutMs: 200 })
      ).rejects.toMatchObject({ status: 500, code: 'unknown' })
      expect(Date.now() - startedAtMs).toBeLessThan(5_000)
    } finally {
      await server.close()
    }
  }, 15_000)

  it('releases an event stream that ends the command without a terminal event', async () => {
    let streamClosed: () => void = () => {}
    const closed = new Promise<void>((resolve) => {
      streamClosed = resolve
    })
    const server = await startFakeAgent((request, response) => {
      response.on('close', streamClosed)
      void request.resume()
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      // A line that is not a protocol event fails the command at once; the socket stays open.
      response.write('{"type":"started","seq":0,"pid":1}\n{"type":"bogus","seq":1}\n')
    })
    try {
      const sandbox = createAgentSandboxHandle(connection({ baseUrl: server.baseUrl }))
      await expect(sandbox.runCommand('true', { timeoutMs: 10_000 })).rejects.toThrow(
        /Lost the sandbox command/
      )
      await expect(
        Promise.race([closed.then(() => 'closed'), sleep(2_000).then(() => 'open')])
      ).resolves.toBe('closed')
    } finally {
      await server.close()
    }
  })
})

describe('agent requests under Bun', () => {
  /**
   * Sim's app image runs under Bun, whose fetch sends every request through `HTTP(S)_PROXY`
   * unless told otherwise, so an operator's proxy would carry the agent's bearer token in plain
   * HTTP. Vitest runs on Node, whose fetch ignores those variables, so the client runs in a `bun`
   * child here, with a proxy configured that must never see a request.
   */
  it('reaches the agent directly whatever HTTP_PROXY says', async () => {
    let proxied = 0
    const proxy = await startFakeAgent((_request, response) => {
      proxied++
      response.writeHead(502).end()
    })
    const target = await startFakeAgent((request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(
        request.url === '/healthz'
          ? JSON.stringify({ ok: true, protocol: 1, agentVersion: 'fake' })
          : JSON.stringify({ remainingMs: 1 })
      )
    })
    try {
      const script = `
        const { SandboxAgentClient } = await import('@/lib/execution/remote-sandbox/agent/client')
        const client = new SandboxAgentClient(${JSON.stringify(target.baseUrl)}, 'token')
        const result = {
          healthy: await client.checkHealth(AbortSignal.timeout(5000), 5000),
          remainingMs: await client.remainingLifetimeMs(),
        }
        process.stdout.write('\\nRESULT ' + JSON.stringify(result) + '\\n')
        process.exit(0)
      `
      const { stdout } = await promisify(execFile)('bun', ['-e', script], {
        cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../'),
        env: { ...process.env, HTTP_PROXY: proxy.baseUrl, http_proxy: proxy.baseUrl, NO_PROXY: '' },
        timeout: 30_000,
      })
      const line = stdout.split('\n').find((entry) => entry.startsWith('RESULT '))
      expect(line && JSON.parse(line.slice('RESULT '.length))).toEqual({
        healthy: true,
        remainingMs: 1,
      })
      expect(proxied).toBe(0)
    } finally {
      await Promise.all([proxy.close(), target.close()])
    }
  })
})
