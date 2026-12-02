/**
 * Provider conformance: the same input must produce the same `SandboxExecutionResult` on every
 * provider. A divergence here is exactly what would surface as a broken failover mid-incident, so
 * every shared scenario runs once per provider from a single table.
 *
 * E2B and Daytona run against their mocked SDKs. Kubernetes runs its real provider against a
 * stand-in cluster whose kubelet starts the real `sim-sandbox-agent` for every pod, so its runs
 * execute real programs on this machine. A scenario therefore runs code that really produces what
 * its `stub*` calls describe: the SDK fixtures script that outcome, and the agent fixture leaves
 * it to the program. Needs `bun`, `python3`, `node`, and `curl` on PATH.
 */
import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import type { V1Pod } from '@kubernetes/client-node'
import {
  readProcessEvents,
  SANDBOX_AGENT_ROUTES,
  type StartProcessRequest,
} from '@sim/sandbox-agent-protocol'
import { startTestAgent, type TestAgent } from '@sim/sandbox-agent-protocol/testing'
import { envMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { CodeLanguage } from '@/lib/execution/languages'
import type { SandboxAgentClient } from '@/lib/execution/remote-sandbox/agent/client'
import type { SandboxCluster } from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import { SANDBOX_OUTPUT_DIR_SENTINEL } from '@/lib/execution/remote-sandbox/paths'

const {
  mockResolveSandbox,
  mockProvisionRuntime,
  mockE2BCreate,
  mockE2BRunCode,
  mockE2BCommandsRun,
  mockE2BCommandsConnect,
  mockE2BCommandsKill,
  mockE2BFilesGetInfo,
  mockE2BFilesRead,
  mockE2BFilesRemove,
  mockE2BFilesWrite,
  mockE2BFilesList,
  mockE2BKill,
  mockDaytonaCreate,
  mockInterpreterRunCode,
  mockProcessCodeRun,
  mockExecuteCommand,
  mockGetFileDetails,
  mockListFiles,
  mockUploadFile,
  mockDownloadFile,
  mockDownloadFileStream,
  mockCreateFolder,
  mockDeleteFile,
  mockDelete,
  mockCreateSession,
  mockExecuteSessionCommand,
  mockGetSessionCommandLogs,
  mockGetSessionCommand,
  mockSendSessionCommandInput,
  mockDeleteSession,
  mockRecordSandboxProviderLimit,
  mockRecordSandboxTeardownFailure,
  kubernetesStandIns,
} = vi.hoisted(() => ({
  mockResolveSandbox: vi.fn(),
  mockProvisionRuntime: vi.fn(),
  mockE2BCreate: vi.fn(),
  mockE2BRunCode: vi.fn(),
  mockE2BCommandsRun: vi.fn(),
  mockE2BCommandsConnect: vi.fn(),
  mockE2BCommandsKill: vi.fn(),
  mockE2BFilesGetInfo: vi.fn(),
  mockE2BFilesRead: vi.fn(),
  mockE2BFilesRemove: vi.fn(),
  mockE2BFilesWrite: vi.fn(),
  mockE2BFilesList: vi.fn(),
  mockE2BKill: vi.fn(),
  mockDaytonaCreate: vi.fn(),
  mockInterpreterRunCode: vi.fn(),
  mockProcessCodeRun: vi.fn(),
  mockExecuteCommand: vi.fn(),
  mockGetFileDetails: vi.fn(),
  mockListFiles: vi.fn(),
  mockUploadFile: vi.fn(),
  mockDownloadFile: vi.fn(),
  mockDownloadFileStream: vi.fn(),
  mockCreateFolder: vi.fn(),
  mockDeleteFile: vi.fn(),
  mockDelete: vi.fn(),
  mockCreateSession: vi.fn(),
  mockExecuteSessionCommand: vi.fn(),
  mockGetSessionCommandLogs: vi.fn(),
  mockGetSessionCommand: vi.fn(),
  mockSendSessionCommandInput: vi.fn(),
  mockDeleteSession: vi.fn(),
  mockRecordSandboxProviderLimit: vi.fn(),
  mockRecordSandboxTeardownFailure: vi.fn(),
  kubernetesStandIns: {
    cluster: null as SandboxCluster | null,
    /** Pod IP to the base URL of the agent the kubelet stand-in started for that pod. */
    agentUrls: new Map<string, string>(),
    interceptAgentRequest: ((_route, _options, proceed) => proceed()) as AgentRequestInterceptor,
  },
}))

vi.mock('@e2b/code-interpreter', () => ({ Sandbox: { create: mockE2BCreate } }))
vi.mock('@daytona/sdk', () => ({
  Daytona: class {
    create = mockDaytonaCreate
  },
}))
vi.mock('@/lib/core/execution-limits/metrics', () => ({
  recordSandboxProviderLimit: mockRecordSandboxProviderLimit,
  recordSandboxTeardownFailure: mockRecordSandboxTeardownFailure,
}))
vi.mock('@/lib/execution/remote-sandbox/resolve', () => ({
  resolveWorkspaceSandbox: mockResolveSandbox,
  provisionRuntimeDependencies: mockProvisionRuntime,
  invalidateSandboxResolution: vi.fn(),
  RUNTIME_INSTALL_TIMEOUT_MS: 240_000,
}))

/**
 * The Kubernetes provider's two outside boundaries, standing in for a cluster: its API (the
 * {@link StandInCluster} below) and the pod network, which routes a pod IP to the loopback port
 * its agent listens on (a real pod's agent always binds the protocol's fixed port, which two
 * agents on one machine cannot share). Every agent request also passes the fixture's recorder.
 */
vi.mock('@/lib/execution/remote-sandbox/kubernetes/cluster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/cluster')>()),
  loadDefaultKubeConfig: async () => ({}),
  openSandboxCluster: async () => kubernetesStandIns.cluster,
}))
vi.mock('@/lib/execution/remote-sandbox/kubernetes/pod', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/pod')>()),
  agentBaseUrl: (pod: V1Pod) => kubernetesStandIns.agentUrls.get(pod.status?.podIP ?? '') ?? null,
}))
vi.mock('@/lib/execution/remote-sandbox/agent/client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/execution/remote-sandbox/agent/client')>()
  class RecordedSandboxAgentClient extends actual.SandboxAgentClient {
    override request(route: string, options: AgentRequestOptions = {}): Promise<Response> {
      return kubernetesStandIns.interceptAgentRequest(route, options, () =>
        super.request(route, options)
      )
    }
  }
  return { ...actual, SandboxAgentClient: RecordedSandboxAgentClient }
})

import { getMaxExecutionTimeout } from '@/lib/core/execution-limits'
import {
  executeInSandbox,
  executeShellInSandbox,
  SIM_RESULT_PREFIX,
  withPiSandbox,
} from '@/lib/execution/remote-sandbox'
import {
  daytonaProvider,
  resolveDaytonaSandboxLifetimeMs,
} from '@/lib/execution/remote-sandbox/daytona'
import {
  E2B_MAX_SANDBOX_LIFETIME_MS,
  e2bProvider,
  resolveE2BSandboxLifetimeMs,
} from '@/lib/execution/remote-sandbox/e2b'
import {
  MAX_SANDBOX_OUTPUT_BYTES,
  MAX_SANDBOX_OUTPUT_FILES,
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES,
  readTrustedSandboxOutputCost,
} from '@/lib/execution/remote-sandbox/output-limits'
import {
  PI_SANDBOX_MIN_LIFETIME_MS,
  resolvePiSandboxLifetimeMs,
} from '@/lib/execution/remote-sandbox/pi-lifetime'
import { resolveProvider } from '@/lib/execution/remote-sandbox/provider'
import type { SandboxProviderId } from '@/lib/execution/remote-sandbox/types'

/**
 * Where scenarios put the files they name. The real agent shares this machine's filesystem, so
 * these stand for sandbox paths (`/out`, `/mnt`, `/tmp/sim/outputs`) the test user can write.
 */
const SANDBOX_DIR = realpathSync(mkdtempSync(path.join(tmpdir(), 'sim-conformance-')))
// A root agent runs sandbox-user operations as uid 1000, which must be able to write here too.
if (process.getuid?.() === 0) chmodSync(SANDBOX_DIR, 0o777)
const OUT_DIR = `${SANDBOX_DIR}/out`
const MOUNT_DIR = `${SANDBOX_DIR}/mnt`
const OUTPUTS_DIR = `${SANDBOX_DIR}/outputs`

/** Text a scenario's program writes: literal, or one string repeated too long to inline. */
type ProgramText = string | { repeat: string; times: number; suffix?: string }

/** What a scenario's program does, in the order listed. */
interface ProgramEffects {
  directories?: string[]
  files?: Record<string, ProgramText>
  fifos?: string[]
  stdout?: ProgramText
  stderr?: ProgramText
  sleepSeconds?: number
  exitCode?: number
}

function pythonText(text: ProgramText): string {
  if (typeof text === 'string') return JSON.stringify(text)
  const repeated = `${JSON.stringify(text.repeat)} * ${text.times}`
  return text.suffix ? `${repeated} + ${JSON.stringify(text.suffix)}` : repeated
}

/**
 * Python source with exactly these effects: what a real agent runs where an SDK fixture scripts
 * the same outcome. JSON string literals are valid Python string literals.
 */
function pythonProgram(effects: ProgramEffects): string {
  const lines = ['import os, sys, time']
  for (const directory of effects.directories ?? []) {
    lines.push(`os.makedirs(${JSON.stringify(directory)}, exist_ok=True)`)
  }
  for (const [file, text] of Object.entries(effects.files ?? {})) {
    lines.push(
      `os.makedirs(os.path.dirname(${JSON.stringify(file)}), exist_ok=True)`,
      `open(${JSON.stringify(file)}, "w").write(${pythonText(text)})`
    )
  }
  for (const fifo of effects.fifos ?? []) {
    lines.push(
      `os.makedirs(os.path.dirname(${JSON.stringify(fifo)}), exist_ok=True)`,
      `os.mkfifo(${JSON.stringify(fifo)})`
    )
  }
  if (effects.stdout !== undefined) {
    lines.push(`sys.stdout.write(${pythonText(effects.stdout)})`, 'sys.stdout.flush()')
  }
  if (effects.stderr !== undefined) {
    lines.push(`sys.stderr.write(${pythonText(effects.stderr)})`, 'sys.stderr.flush()')
  }
  if (effects.sleepSeconds !== undefined) lines.push(`time.sleep(${effects.sleepSeconds})`)
  if (effects.exitCode !== undefined) lines.push(`sys.exit(${effects.exitCode})`)
  return lines.join('\n')
}

/**
 * Answers every request with `status` and `body` on loopback, standing in for the presigned URL a
 * mounted file is fetched from. A 404 fails `curl -f` at once, where an unreachable host would
 * spend its retries.
 */
async function serveMountedFile(
  status: number,
  body: string
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((_request, response) => response.writeHead(status).end(body))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/presigned?x=1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

/** A shell command with the effects of {@link pythonProgram}. */
function shellProgram(effects: ProgramEffects): string {
  return `python3 -c '${pythonProgram(effects).replaceAll("'", `'\\''`)}'`
}

interface CapturedSandboxWrite {
  path: string
  content: unknown
  order: number
}

interface OutputDirListingEntry {
  path: string
  size: number
  kind?: 'file' | 'dir'
}

/**
 * Everything a shared conformance scenario needs to drive or observe one provider. Adding a
 * provider is one entry in {@link CONFORMANCE_PROVIDERS}; a scenario never branches on the id.
 *
 * `stub*` hooks describe what the scenario's program does. An SDK fixture scripts that outcome;
 * the agent fixture runs the program, so there they do nothing (beyond an `onRead` callback).
 * `fail*`, `stall*`, and `replace*` hooks inject a fault at the provider's own boundary: the SDK
 * call for an SDK fixture, the agent request or cluster call for the agent fixture.
 */
interface ConformanceProviderFixture {
  /** Images the env configures for each kind, as the provider's create call names them. */
  images: { function: string; mothership: string; doc: string }
  /** A failed command's stderr also reaches stdout. */
  mergesStderrIntoStdout: boolean
  /** The provider charges for sandbox time; a self-hosted one meters it at zero cost. */
  billsUsage: boolean
  /** The fixture scripts a provider SDK, so it can report output no program produced. */
  scriptsSdk: boolean
  stubCodeRun(stdout: string): void
  stubShellCommand(stdout: string, stderr: string, exitCode: number): void
  /** Streams one chunk from the next started process after the stream handshake. */
  stubStreamedStdoutOnce(chunk: string): void
  /** Streams one chunk to a Pi runner's stdout and completes it successfully. */
  stubPiStdoutOnce(chunk: string): void
  stubPiStderrOnce(chunk: string): void
  /** The next process runs past its budget. */
  stubTimeoutOnce(): void
  /** Runs `effect` inside the next process, which then ends as timed out. */
  stubTimedOutProcessAfterOnce(effect: () => void): void
  stubMountFetchFailure(): void
  stubOutputFileSizes(...sizes: number[]): void
  stubNonRegularOutputFile(): void
  stubOutputFileRead(content: string | Uint8Array, onRead?: () => void): void
  stubOutputDirListing(entries: OutputDirListingEntry[]): void
  /** The next process start runs `before`, then rejects with `error`. */
  failNextProcess(error: Error, before?: () => void): void
  /** Every process start rejects with `error`. */
  failProcesses(error: Error): void
  /** The write after the next `after` writes (default 0) rejects with `error`. */
  failNextWrite(error: Error, options?: { after?: number }): void
  /** The next write runs `effect` instead of writing, and reports success. */
  replaceNextWrite(effect: () => void): void
  stallNextWrite(): void
  failNextInspect(error: Error): void
  stallNextInspect(): void
  failNextRead(error: Error): void
  /** Holds the next create until the returned release runs, which completes it. */
  stallNextCreate(): () => void
  failNextTeardown(error: Error): void
  /** Vitest's global call order of the first create. */
  createdAt(): number
  teardowns(): number
  launches(): number
  reads(): number
  listings(): number
  removedPaths(): string[]
  /** Every file write in call order, including the runtime's own files. */
  writes(): CapturedSandboxWrite[]
  launchedCommands(): string[]
  /**
   * Asserts the first command's environment holds `expected` and never `secret`, and reports
   * when that environment was delivered and when the command launched.
   */
  expectCommandEnvironment(
    expected: Record<string, string | undefined>,
    secret?: string
  ): { deliveredAt: number; launchedAt: number }
  expectCommandEnvironmentLacks(name: string): void
  expectCreatedWithImage(image: string, nth?: number): void
  expectLifetimeBudget(budgetMs: number): void
  expectCommandBudget(budgetMs: number, exclusiveFloorMs: number): void
  expectJavaScriptPreloadLaunch(): void
}

/** The SDK mocks an SDK fixture's generic fault and observation hooks are written over. */
interface SdkMocks {
  create: Mock
  kill: Mock
  write: Mock
  read: Mock
  inspect: Mock
  list: Mock
  remove: Mock
  /** Starts a process inside the sandbox. */
  launch: Mock
  /** Settles a started process: its output callbacks and its outcome. */
  process: Mock
  timeoutError(): Error
  /** The object a stalled create resolves with after the caller gave up. */
  lateSandbox(): unknown
}

/** A fixture over a mocked SDK, which also exposes the SDK's own error and late sandbox. */
type MockedSdkFixture = ConformanceProviderFixture & Pick<SdkMocks, 'timeoutError' | 'lateSandbox'>

type SdkHooks = Pick<
  ConformanceProviderFixture,
  | 'stubTimeoutOnce'
  | 'failNextProcess'
  | 'failProcesses'
  | 'failNextWrite'
  | 'replaceNextWrite'
  | 'stallNextWrite'
  | 'failNextInspect'
  | 'stallNextInspect'
  | 'failNextRead'
  | 'stallNextCreate'
  | 'failNextTeardown'
  | 'createdAt'
  | 'teardowns'
  | 'launches'
  | 'reads'
  | 'listings'
  | 'removedPaths'
>

function sdkHooks(mocks: SdkMocks): SdkHooks {
  return {
    stubTimeoutOnce() {
      mocks.process.mockRejectedValueOnce(mocks.timeoutError())
    },
    failNextProcess(error, before) {
      mocks.process.mockImplementationOnce(async () => {
        before?.()
        throw error
      })
    },
    failProcesses(error) {
      mocks.process.mockRejectedValue(error)
    },
    failNextWrite(error, options) {
      for (let index = 0; index < (options?.after ?? 0); index++) {
        mocks.write.mockResolvedValueOnce(undefined)
      }
      mocks.write.mockRejectedValueOnce(error)
    },
    replaceNextWrite(effect) {
      mocks.write.mockImplementationOnce(async () => {
        effect()
      })
    },
    stallNextWrite() {
      mocks.write.mockImplementationOnce(() => new Promise<void>(() => {}))
    },
    failNextInspect(error) {
      mocks.inspect.mockRejectedValueOnce(error)
    },
    stallNextInspect() {
      mocks.inspect.mockImplementationOnce(() => new Promise<unknown>(() => {}))
    },
    failNextRead(error) {
      mocks.read.mockRejectedValueOnce(error)
    },
    stallNextCreate() {
      let resolveCreate: (value: unknown) => void = () => {}
      mocks.create.mockReturnValueOnce(
        new Promise<unknown>((resolve) => {
          resolveCreate = resolve
        })
      )
      return () => resolveCreate(mocks.lateSandbox())
    },
    failNextTeardown(error) {
      mocks.kill.mockRejectedValueOnce(error)
    },
    createdAt: () => mocks.create.mock.invocationCallOrder[0],
    teardowns: () => mocks.kill.mock.calls.length,
    launches: () => mocks.launch.mock.calls.length,
    reads: () => mocks.read.mock.calls.length,
    listings: () => mocks.list.mock.calls.length,
    removedPaths: () => mocks.remove.mock.calls.map(([removed]) => String(removed)),
  }
}

function daytonaEnvironmentFile(fixture: ConformanceProviderFixture): string | undefined {
  const environmentWrite = fixture.writes().find((write) => write.path.startsWith('/tmp/.sim-env-'))
  return environmentWrite ? sandboxWriteBuffer(environmentWrite.content).toString() : undefined
}

const e2bFixture: MockedSdkFixture = {
  images: {
    function: 'sim-function:f47ac10b-58cc-4372-a567-0e02b2c3d479',
    mothership: 'mothership-shell',
    doc: 'mothership-docs',
  },
  mergesStderrIntoStdout: false,
  billsUsage: true,
  scriptsSdk: true,
  ...sdkHooks({
    create: mockE2BCreate,
    kill: mockE2BKill,
    write: mockE2BFilesWrite,
    read: mockE2BFilesRead,
    inspect: mockE2BFilesGetInfo,
    list: mockE2BFilesList,
    remove: mockE2BFilesRemove,
    launch: mockE2BCommandsRun,
    process: mockE2BCommandsRun,
    timeoutError: () => e2bFixture.timeoutError(),
    lateSandbox: () => e2bFixture.lateSandbox(),
  }),
  timeoutError() {
    const error = new Error('Execution timed out — the timeoutMs option was reached')
    error.name = 'TimeoutError'
    return error
  },
  stubCodeRun(stdout) {
    mockE2BCommandsRun.mockResolvedValue({ stdout, stderr: '', exitCode: 0 })
  },
  stubShellCommand(stdout, stderr, exitCode) {
    mockE2BCommandsRun.mockResolvedValueOnce({ stdout, stderr, exitCode })
  },
  stubStreamedStdoutOnce(chunk) {
    mockE2BCommandsRun.mockImplementationOnce(async (_command, options) => {
      options.onStdout(chunk)
    })
  },
  stubPiStdoutOnce(chunk) {
    mockE2BCommandsRun.mockImplementationOnce(async (_command, options) => {
      options.onStdout?.(chunk)
      return { stdout: chunk, stderr: '', exitCode: 0 }
    })
  },
  stubPiStderrOnce(chunk) {
    mockE2BCommandsRun.mockImplementationOnce(async (_command, options) => {
      options.onStderr(chunk)
    })
  },
  stubTimedOutProcessAfterOnce(effect) {
    mockE2BCommandsRun.mockImplementationOnce(async () => {
      effect()
      throw e2bFixture.timeoutError()
    })
  },
  stubMountFetchFailure() {
    mockE2BCommandsRun.mockRejectedValue(new Error('curl: (22) 404'))
  },
  stubOutputFileSizes(...sizes) {
    for (const size of sizes) {
      mockE2BFilesGetInfo.mockResolvedValueOnce({ size, type: 'file' })
    }
  },
  stubNonRegularOutputFile() {
    mockE2BFilesGetInfo.mockResolvedValueOnce({ size: 1, type: 'symlink' })
  },
  stubOutputFileRead(content, onRead) {
    mockE2BFilesRead.mockImplementationOnce(async () => {
      onRead?.()
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(typeof content === 'string' ? Buffer.from(content) : content)
          controller.close()
        },
      })
    })
  },
  stubOutputDirListing(entries) {
    mockE2BFilesList.mockResolvedValueOnce(
      entries.map((entry) => ({
        name: entry.path.split('/').pop(),
        path: entry.path,
        size: entry.size,
        type: entry.kind === 'dir' ? 'dir' : 'file',
      }))
    )
  },
  lateSandbox() {
    return {
      sandboxId: 'late-sandbox',
      commands: { run: mockE2BCommandsRun },
      files: {
        getInfo: mockE2BFilesGetInfo,
        read: mockE2BFilesRead,
        remove: mockE2BFilesRemove,
        write: mockE2BFilesWrite,
      },
      kill: mockE2BKill,
    }
  },
  writes() {
    return mockE2BFilesWrite.mock.calls.map((call, index) => ({
      path: String(call[0]),
      content: call[1],
      order: mockE2BFilesWrite.mock.invocationCallOrder[index],
    }))
  },
  launchedCommands() {
    return mockE2BCommandsRun.mock.calls.map((call) => call[0])
  },
  expectCommandEnvironment(expected, secret) {
    const [, options] = mockE2BCommandsRun.mock.calls[0]
    expect(options.envs).toMatchObject(expected)
    if (secret !== undefined) expect(JSON.stringify(options.envs)).not.toContain(secret)
    const launchedAt = mockE2BCommandsRun.mock.invocationCallOrder[0]
    return { deliveredAt: launchedAt, launchedAt }
  },
  expectCommandEnvironmentLacks(name) {
    expect(mockE2BCommandsRun.mock.calls[0][1].envs?.[name]).toBe(undefined)
  },
  expectCreatedWithImage(image, nth) {
    if (nth === undefined) {
      expect(mockE2BCreate).toHaveBeenCalledWith(image, expect.anything())
    } else {
      expect(mockE2BCreate).toHaveBeenNthCalledWith(nth, image, expect.anything())
    }
  },
  expectLifetimeBudget(budgetMs) {
    const sandboxTimeoutMs = mockE2BCreate.mock.calls[0][1].timeoutMs
    expect(sandboxTimeoutMs).toBeGreaterThan(budgetMs - 1000)
    expect(sandboxTimeoutMs).toBeLessThanOrEqual(budgetMs)
  },
  expectCommandBudget(budgetMs, exclusiveFloorMs) {
    const commandTimeoutMs = mockE2BCommandsRun.mock.calls.at(-1)?.[1].timeoutMs
    expect(commandTimeoutMs).toBeGreaterThan(exclusiveFloorMs)
    expect(commandTimeoutMs).toBeLessThanOrEqual(budgetMs)
  },
  expectJavaScriptPreloadLaunch() {
    expect(mockE2BCommandsRun.mock.calls.at(-1)?.[1].envs.SIM_PRELOAD_PATH).toMatch(
      /^\.\/\.sim-function-[A-Za-z0-9_-]+\.cjs$/
    )
  },
}

/** Daytona rounding for the budgets the scenarios use: whole minutes, whole seconds. */
const DAYTONA_ROUNDED_BUDGETS: Readonly<
  Record<number, { ttlMinutes: number; commandSeconds: number }>
> = {
  46000: { ttlMinutes: 1, commandSeconds: 46 },
  10000: { ttlMinutes: 1, commandSeconds: 10 },
}

function daytonaRoundedBudget(budgetMs: number): { ttlMinutes: number; commandSeconds: number } {
  const rounded = DAYTONA_ROUNDED_BUDGETS[budgetMs]
  if (!rounded) throw new Error(`No expected Daytona rounding for a ${budgetMs}ms budget`)
  return rounded
}

const daytonaFixture: MockedSdkFixture = {
  images: {
    function: '7d9d12d6-5f2a-44df-9cc2-a20203f3813b',
    mothership: 'mothership-shell:v1',
    doc: 'mothership-docs:v1',
  },
  mergesStderrIntoStdout: true,
  billsUsage: true,
  scriptsSdk: true,
  ...sdkHooks({
    create: mockDaytonaCreate,
    kill: mockDelete,
    write: mockUploadFile,
    read: mockDownloadFileStream,
    inspect: mockGetFileDetails,
    list: mockListFiles,
    remove: mockDeleteFile,
    launch: mockExecuteSessionCommand,
    process: mockGetSessionCommandLogs,
    timeoutError: () => daytonaFixture.timeoutError(),
    lateSandbox: () => daytonaFixture.lateSandbox(),
  }),
  timeoutError() {
    const error = new Error('Execution timed out: operation exceeded the configured timeout')
    error.name = 'DaytonaTimeoutError'
    return error
  },
  stubCodeRun(stdout) {
    mockGetSessionCommandLogs.mockImplementation(
      async (_sessionId: string, _commandId: string, onStdout: (chunk: string) => void) => {
        emitDaytonaStreamReady(onStdout)
        if (stdout) onStdout(stdout)
      }
    )
    mockGetSessionCommand.mockResolvedValue({ exitCode: 0 })
  },
  stubShellCommand(stdout, stderr, exitCode) {
    mockGetSessionCommandLogs.mockImplementationOnce(
      async (
        _sessionId: string,
        _commandId: string,
        onStdout: (chunk: string) => void,
        onStderr: (chunk: string) => void
      ) => {
        emitDaytonaStreamReady(onStdout)
        if (stdout) onStdout(stdout)
        if (stderr) onStderr(stderr)
      }
    )
    mockGetSessionCommand.mockResolvedValueOnce({ exitCode })
  },
  stubStreamedStdoutOnce(chunk) {
    mockGetSessionCommandLogs.mockImplementationOnce(async (_sessionId, _commandId, onStdout) => {
      emitDaytonaStreamReady(onStdout)
      onStdout(chunk)
    })
  },
  stubPiStdoutOnce(chunk) {
    mockGetSessionCommandLogs.mockImplementationOnce(
      async (_sessionId: string, _commandId: string, onStdout: (chunk: string) => void) => {
        onStdout(chunk)
      }
    )
    mockGetSessionCommand.mockResolvedValue({ exitCode: 0 })
  },
  stubPiStderrOnce(chunk) {
    mockGetSessionCommandLogs.mockImplementationOnce(
      async (
        _sessionId: string,
        _commandId: string,
        _onStdout: (chunk: string) => void,
        onStderr: (chunk: string) => void
      ) => {
        onStderr(chunk)
      }
    )
  },
  stubTimedOutProcessAfterOnce(effect) {
    mockGetSessionCommandLogs.mockImplementationOnce(async () => {
      effect()
    })
    mockGetSessionCommand.mockResolvedValueOnce({ exitCode: 124 })
  },
  stubMountFetchFailure() {
    daytonaFixture.stubShellCommand('', 'curl: (22) 404', 22)
  },
  stubOutputFileSizes(...sizes) {
    for (const size of sizes) {
      mockGetFileDetails.mockResolvedValueOnce({ size, isDir: false, mode: '-rw-r--r--' })
    }
  },
  stubNonRegularOutputFile() {
    mockGetFileDetails.mockResolvedValueOnce({ size: 1, isDir: false, mode: 'prw-r--r--' })
  },
  stubOutputFileRead(content, onRead) {
    mockDownloadFileStream.mockImplementationOnce(async () => {
      onRead?.()
      return Readable.from([typeof content === 'string' ? Buffer.from(content) : content])
    })
  },
  stubOutputDirListing(entries) {
    mockListFiles.mockResolvedValueOnce(
      entries.map((entry) => ({
        name: entry.path.split('/').pop(),
        path: entry.path,
        size: entry.size,
        isDir: entry.kind === 'dir',
        mode: entry.kind === 'dir' ? 'drwxr-xr-x' : '-rw-r--r--',
      }))
    )
  },
  lateSandbox() {
    return {
      id: 'late-sandbox',
      process: {
        createSession: mockCreateSession,
        executeSessionCommand: mockExecuteSessionCommand,
        getSessionCommandLogs: mockGetSessionCommandLogs,
        getSessionCommand: mockGetSessionCommand,
        deleteSession: mockDeleteSession,
      },
      fs: {
        deleteFile: mockDeleteFile,
        uploadFile: mockUploadFile,
        downloadFileStream: mockDownloadFileStream,
        getFileDetails: mockGetFileDetails,
      },
      delete: mockDelete,
    }
  },
  writes() {
    return mockUploadFile.mock.calls.map((call, index) => ({
      path: String(call[1]),
      content: call[0],
      order: mockUploadFile.mock.invocationCallOrder[index],
    }))
  },
  launchedCommands() {
    return mockExecuteSessionCommand.mock.calls.map((call) => call[1].command)
  },
  expectCommandEnvironment(expected, secret) {
    const environmentWrite = daytonaFixture
      .writes()
      .find((write) => write.path.startsWith('/tmp/.sim-env-'))
    expect(environmentWrite).toBeDefined()
    const environmentFile = sandboxWriteBuffer(environmentWrite?.content).toString()
    for (const [name, value] of Object.entries(expected)) {
      expect(environmentFile).toContain(`${name}='${value ?? ''}'`)
    }
    if (secret !== undefined) expect(environmentFile).not.toContain(secret)
    return {
      deliveredAt: environmentWrite?.order ?? 0,
      launchedAt: mockExecuteSessionCommand.mock.invocationCallOrder[0],
    }
  },
  expectCommandEnvironmentLacks(name) {
    expect(daytonaEnvironmentFile(daytonaFixture) ?? '').not.toContain(`${name}=`)
  },
  expectCreatedWithImage(image, nth) {
    if (nth === undefined) {
      expect(mockDaytonaCreate).toHaveBeenCalledWith(expect.objectContaining({ snapshot: image }))
    } else {
      expect(mockDaytonaCreate).toHaveBeenNthCalledWith(
        nth,
        expect.objectContaining({ snapshot: image })
      )
    }
  },
  expectLifetimeBudget(budgetMs) {
    expect(mockDaytonaCreate.mock.calls[0][0]).toMatchObject({
      ephemeral: true,
      ttlMinutes: daytonaRoundedBudget(budgetMs).ttlMinutes,
    })
  },
  expectCommandBudget(budgetMs) {
    expect(mockExecuteSessionCommand.mock.calls.at(-1)?.[2]).toBe(
      daytonaRoundedBudget(budgetMs).commandSeconds
    )
  },
  expectJavaScriptPreloadLaunch() {
    const uploadedFunctionPaths = mockUploadFile.mock.calls
      .map(([, path]) => String(path))
      .filter((path) => path.includes('.sim-function-'))
    expect(uploadedFunctionPaths).toHaveLength(3)
    expect(uploadedFunctionPaths).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\.sim-function-[A-Za-z0-9_-]+\.mjs$/),
        expect.stringMatching(/^\.sim-function-[A-Za-z0-9_-]+\.cjs$/),
        expect.stringMatching(/^\.sim-function-[A-Za-z0-9_-]+\.sh$/),
      ])
    )
    const environmentWrite = mockUploadFile.mock.calls.find(([, path]) =>
      String(path).startsWith('/tmp/.sim-env-')
    )?.[0]
    const environment = sandboxWriteBuffer(environmentWrite).toString('utf8')
    expect(environment).toMatch(/SIM_CODE_PATH='\.sim-function-[A-Za-z0-9_-]+\.mjs'/)
    expect(environment).toMatch(/SIM_PRELOAD_PATH='\.\/\.sim-function-[A-Za-z0-9_-]+\.cjs'/)
    const launcher = mockUploadFile.mock.calls.find(([, path]) => String(path).endsWith('.sh'))?.[0]
    expect(sandboxWriteBuffer(launcher).toString('utf8')).toContain(
      'ln -s "$SIM_NODE_MODULES_PATH" node_modules'
    )
  },
}

const AGENT_ENTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../sandbox-agent/src/main.ts'
)

/** A started sandbox pod: its record, and the real agent the kubelet stand-in runs for it. */
class StandInPod {
  readonly createdAtMs = Date.now()
  readonly running: Promise<V1Pod | null>
  private agent: TestAgent | null = null
  private removed = false

  constructor(
    public pod: V1Pod,
    podIP: string
  ) {
    this.running = this.start(podIP)
  }

  /** The kubelet stand-in: runs the agent with the pod's env, then reports the pod Running. */
  private async start(podIP: string): Promise<V1Pod | null> {
    const environment = Object.fromEntries(
      (this.pod.spec?.containers[0]?.env ?? []).map(({ name, value }) => [name, value ?? ''])
    )
    const agent = await startTestAgent(AGENT_ENTRY, { env: environment })
    if (this.removed) {
      await agent.stop()
      return null
    }
    this.agent = agent
    kubernetesStandIns.agentUrls.set(podIP, agent.baseUrl)
    this.pod = {
      ...this.pod,
      status: {
        phase: 'Running',
        podIP,
        startTime: new Date(),
        containerStatuses: [
          {
            name: this.pod.spec?.containers[0]?.name ?? '',
            image: this.pod.spec?.containers[0]?.image ?? '',
            imageID: '',
            ready: true,
            restartCount: 0,
            state: { running: {} },
          },
        ],
      },
    }
    return this.pod
  }

  async stop(): Promise<void> {
    this.removed = true
    await this.running.catch(() => null)
    await this.agent?.stop()
  }
}

/** Rejects with the signal's reason once it aborts. */
function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

/**
 * The cluster the Kubernetes provider talks to: pods are records here, and each create starts a
 * real agent with the token digest and deadline from the pod's env, as the kubelet would run the
 * pod. Create and delete are mocks, so a scenario can count or fault them like an SDK's calls.
 */
class StandInCluster implements SandboxCluster {
  readonly namespace = 'sim-sandboxes'
  readonly createPod = vi.fn((pod: V1Pod) => this.schedule(pod))
  readonly deletePod = vi.fn((name: string) => this.remove(name))
  /** Every pod created since the last {@link reset}, deleted ones included. */
  readonly created: StandInPod[] = []
  private readonly pods = new Map<string, StandInPod>()
  private podCount = 0

  async schedule(pod: V1Pod): Promise<V1Pod> {
    const name = pod.metadata?.name ?? ''
    this.podCount++
    const podIP = `10.244.${Math.floor(this.podCount / 250)}.${(this.podCount % 250) + 1}`
    const started = new StandInPod(
      {
        ...pod,
        metadata: {
          ...pod.metadata,
          uid: `uid-${name}`,
          resourceVersion: '1',
          creationTimestamp: new Date(),
        },
        status: { phase: 'Pending' },
      },
      podIP
    )
    this.pods.set(name, started)
    this.created.push(started)
    return started.pod
  }

  async remove(name: string): Promise<void> {
    const pod = this.pods.get(name)
    if (!pod) return
    this.pods.delete(name)
    await pod.stop()
  }

  async readRuntimeClassHandler(): Promise<string | null> {
    return 'runsc'
  }

  async readPod(name: string): Promise<V1Pod | null> {
    return this.pods.get(name)?.pod ?? null
  }

  async listPods(labelSelector: string): Promise<V1Pod[]> {
    const terms = labelSelector.split(',').map((term) => term.split('='))
    return [...this.pods.values()]
      .map(({ pod }) => pod)
      .filter((pod) => terms.every(([key, value]) => pod.metadata?.labels?.[key] === value))
  }

  async listPodEvents(): Promise<[]> {
    return []
  }

  async watchPod(
    name: string,
    _resourceVersion: string | undefined,
    onUpdate: (pod: V1Pod) => boolean,
    signal: AbortSignal
  ): Promise<'matched' | 'deleted' | 'ended'> {
    signal.throwIfAborted()
    const pod = this.pods.get(name)
    if (!pod) return 'deleted'
    const running = await Promise.race([pod.running, whenAborted(signal)])
    if (!running || !this.pods.has(name)) return 'deleted'
    return onUpdate(running) ? 'matched' : 'ended'
  }

  async setExpiresAt(name: string, expiresAtMs: number): Promise<void> {
    const pod = this.pods.get(name)
    if (!pod) return
    pod.pod = {
      ...pod.pod,
      metadata: {
        ...pod.pod.metadata,
        annotations: { ...pod.pod.metadata?.annotations, 'sim.ai/expires-at': String(expiresAtMs) },
      },
    }
  }

  /** Deletes every pod a scenario left behind and forgets the history. */
  async reset(): Promise<void> {
    await Promise.all([...this.pods.keys()].map((name) => this.remove(name)))
    this.created.length = 0
  }
}

const kubernetesCluster = new StandInCluster()
kubernetesStandIns.cluster = kubernetesCluster

type AgentRequestOptions = NonNullable<Parameters<SandboxAgentClient['request']>[1]>

type AgentRequestInterceptor = (
  route: string,
  options: AgentRequestOptions,
  proceed: () => Promise<Response>
) => Promise<Response>

/** The agent requests a scenario observes or faults, by what they do. */
type AgentCall = 'write' | 'read' | 'inspect' | 'list' | 'remove' | 'process'

function agentCallOf(route: string, method: string): AgentCall | null {
  if (route === SANDBOX_AGENT_ROUTES.files) {
    return method === 'PUT' ? 'write' : method === 'DELETE' ? 'remove' : 'read'
  }
  if (route === SANDBOX_AGENT_ROUTES.fileStat) return 'inspect'
  if (route === SANDBOX_AGENT_ROUTES.fileList) return 'list'
  if (route === SANDBOX_AGENT_ROUTES.processes && method === 'POST') return 'process'
  return null
}

interface AgentRequestRecord {
  call: AgentCall
  path?: string
  body?: unknown
  process?: StartProcessRequest
}

/** Every agent request a scenario made, in Vitest's global call order with every other mock. */
const agentRequests = vi.fn<(request: AgentRequestRecord) => void>()

interface AgentFault {
  call: AgentCall
  respond(proceed: () => Promise<Response>): Promise<Response>
  /** Applies to every matching request rather than the next one. */
  persistent?: boolean
}

const agentFaults: AgentFault[] = []

/**
 * Every process-group leader an agent reported starting. Pod deletion ends every process in a
 * pod; the suite's `afterAll` holds the stand-in to the same by requiring each group to be gone.
 */
const startedProcessGroups = new Set<number>()

/** Reads a launch's event stream up to its `started` event, then lets that copy go. */
async function recordStartedProcessGroup(events: ReadableStream<Uint8Array>): Promise<void> {
  for await (const event of readProcessEvents(events)) {
    if (event.type === 'heartbeat') continue
    if (event.type === 'started') startedProcessGroups.add(event.pid)
    return
  }
}

/** Hands the caller one copy of a launch's event stream and records its pid from the other. */
async function observeLaunch(launched: Promise<Response>): Promise<Response> {
  const response = await launched
  if (!response.body) return response
  const [forCaller, forRecord] = response.body.tee()
  void recordStartedProcessGroup(forRecord).catch(() => {})
  return new Response(forCaller, response)
}

/** True while any process in the group `pgid` leads exists. */
function processGroupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}

kubernetesStandIns.interceptAgentRequest = (route, options, proceed) => {
  const call = agentCallOf(route, options.method ?? 'GET')
  if (!call) return proceed()
  agentRequests({
    call,
    ...(options.query?.path !== undefined ? { path: options.query.path } : {}),
    ...(options.body !== undefined ? { body: options.body } : {}),
    ...(call === 'process' ? { process: options.json as StartProcessRequest } : {}),
  })
  const proceedObserved = call === 'process' ? () => observeLaunch(proceed()) : proceed
  const index = agentFaults.findIndex((fault) => fault.call === call)
  if (index === -1) return proceedObserved()
  const fault = agentFaults[index]
  if (!fault.persistent) agentFaults.splice(index, 1)
  return fault.respond(proceedObserved)
}

function recordedAgentRequests(call: AgentCall): Array<AgentRequestRecord & { order: number }> {
  return agentRequests.mock.calls.flatMap(([request], index) =>
    request.call === call
      ? [{ ...request, order: agentRequests.mock.invocationCallOrder[index] }]
      : []
  )
}

function launchedProcesses(): Array<StartProcessRequest & { order: number }> {
  return recordedAgentRequests('process').flatMap(({ process, order }) =>
    process ? [{ ...process, order }] : []
  )
}

function rejectAgentRequest(error: Error): () => Promise<Response> {
  return async () => {
    throw error
  }
}

const neverSettles = () => new Promise<Response>(() => {})

/**
 * The real Kubernetes provider over the stand-in cluster, with a real agent per pod. Its `stub*`
 * hooks do nothing: the scenario's program produces the outcome they describe.
 */
const kubernetesFixture: ConformanceProviderFixture = {
  images: {
    function: 'registry.test/sim-function:conformance',
    mothership: 'registry.test/mothership-shell:conformance',
    doc: 'registry.test/mothership-docs:conformance',
  },
  mergesStderrIntoStdout: false,
  billsUsage: false,
  scriptsSdk: false,
  stubCodeRun() {},
  stubShellCommand() {},
  stubStreamedStdoutOnce() {},
  stubPiStdoutOnce() {},
  stubPiStderrOnce() {},
  stubTimeoutOnce() {},
  stubTimedOutProcessAfterOnce() {},
  stubMountFetchFailure() {},
  stubOutputFileSizes() {},
  stubNonRegularOutputFile() {},
  stubOutputFileRead(_content, onRead) {
    if (!onRead) return
    agentFaults.push({
      call: 'read',
      respond(proceed) {
        onRead()
        return proceed()
      },
    })
  },
  stubOutputDirListing() {},
  failNextProcess(error, before) {
    agentFaults.push({
      call: 'process',
      async respond() {
        before?.()
        throw error
      },
    })
  },
  failProcesses(error) {
    agentFaults.push({ call: 'process', respond: rejectAgentRequest(error), persistent: true })
  },
  failNextWrite(error, options) {
    for (let index = 0; index < (options?.after ?? 0); index++) {
      agentFaults.push({ call: 'write', respond: (proceed) => proceed() })
    }
    agentFaults.push({ call: 'write', respond: rejectAgentRequest(error) })
  },
  replaceNextWrite(effect) {
    agentFaults.push({
      call: 'write',
      async respond() {
        effect()
        return new Response(null)
      },
    })
  },
  stallNextWrite() {
    agentFaults.push({ call: 'write', respond: neverSettles })
  },
  failNextInspect(error) {
    agentFaults.push({ call: 'inspect', respond: rejectAgentRequest(error) })
  },
  stallNextInspect() {
    agentFaults.push({ call: 'inspect', respond: neverSettles })
  },
  failNextRead(error) {
    agentFaults.push({ call: 'read', respond: rejectAgentRequest(error) })
  },
  stallNextCreate() {
    let release: () => void = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    kubernetesCluster.createPod.mockImplementationOnce(async (pod) => {
      await released
      return kubernetesCluster.schedule(pod)
    })
    return release
  },
  failNextTeardown(error) {
    kubernetesCluster.deletePod.mockRejectedValueOnce(error)
  },
  createdAt: () => kubernetesCluster.createPod.mock.invocationCallOrder[0],
  teardowns: () => kubernetesCluster.deletePod.mock.calls.length,
  launches: () => recordedAgentRequests('process').length,
  reads: () => recordedAgentRequests('read').length,
  listings: () => recordedAgentRequests('list').length,
  removedPaths: () => recordedAgentRequests('remove').map(({ path: removed }) => removed ?? ''),
  writes() {
    return recordedAgentRequests('write').map(({ path: written, body, order }) => ({
      path: written ?? '',
      content: body,
      order,
    }))
  },
  launchedCommands() {
    return launchedProcesses().map((process) => process.shell ?? process.argv?.join(' ') ?? '')
  },
  expectCommandEnvironment(expected, secret) {
    const [first] = launchedProcesses()
    expect(first?.envs).toMatchObject(expected)
    if (secret !== undefined) expect(JSON.stringify(first?.envs)).not.toContain(secret)
    return { deliveredAt: first?.order ?? 0, launchedAt: first?.order ?? 0 }
  },
  expectCommandEnvironmentLacks(name) {
    expect(launchedProcesses()[0]?.envs?.[name]).toBe(undefined)
  },
  expectCreatedWithImage(image, nth) {
    const images = kubernetesCluster.createPod.mock.calls.map(
      ([pod]) => pod.spec?.containers[0]?.image
    )
    if (nth === undefined) expect(images).toContain(image)
    else expect(images[nth - 1]).toBe(image)
  },
  expectLifetimeBudget(budgetMs) {
    const [pod] = kubernetesCluster.created
    const lifetimeMs =
      Number(pod?.pod.metadata?.annotations?.['sim.ai/expires-at']) - (pod?.createdAtMs ?? 0)
    expect(lifetimeMs).toBeGreaterThan(budgetMs - 1000)
    expect(lifetimeMs).toBeLessThanOrEqual(budgetMs)
  },
  expectCommandBudget(budgetMs, exclusiveFloorMs) {
    const commandTimeoutMs = launchedProcesses().at(-1)?.timeoutMs
    expect(commandTimeoutMs).toBeGreaterThan(exclusiveFloorMs)
    expect(commandTimeoutMs).toBeLessThanOrEqual(budgetMs)
  },
  expectJavaScriptPreloadLaunch() {
    expect(launchedProcesses().at(-1)?.envs?.SIM_PRELOAD_PATH).toMatch(
      /^\.\/\.sim-function-[A-Za-z0-9_-]+\.cjs$/
    )
  },
}

const CONFORMANCE_PROVIDERS = {
  e2b: e2bFixture,
  daytona: daytonaFixture,
  kubernetes: kubernetesFixture,
} satisfies Record<SandboxProviderId, ConformanceProviderFixture>

const PROVIDERS = Object.keys(CONFORMANCE_PROVIDERS) as SandboxProviderId[]

/** Points the shared layer at one provider via the SANDBOX_PROVIDER env var. */
function useProvider(provider: SandboxProviderId) {
  mockEnv.SANDBOX_PROVIDER = provider
}

function emitDaytonaStreamReady(onStdout: (chunk: string) => void): void {
  const command = mockExecuteSessionCommand.mock.calls.at(-1)?.[1]?.command
  if (typeof command === 'string' && command.includes('__SIM_DAYTONA_STREAM_READY__')) {
    onStdout('__SIM_DAYTONA_STREAM_READY__\n')
  }
}

/** Writes the code under test asked for, excluding the runtime's own function files. */
function capturedSandboxWrites(fixture: ConformanceProviderFixture): CapturedSandboxWrite[] {
  return fixture.writes().filter((write) => !write.path.includes('.sim-function-'))
}

function sandboxWriteBuffer(content: unknown): Buffer {
  if (typeof content === 'string') return Buffer.from(content)
  if (content instanceof ArrayBuffer) return Buffer.from(content)
  if (ArrayBuffer.isView(content)) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength)
  }
  throw new Error('Unexpected sandbox write content')
}

function expectPrivateInputsUseSandboxTeardown(fixture: ConformanceProviderFixture): void {
  const writes = capturedSandboxWrites(fixture).filter((write) =>
    write.path.startsWith('/tmp/.sim-private-input-')
  )
  expect(writes.length).toBeGreaterThan(0)
  const removed = fixture
    .removedPaths()
    .filter((removedPath) => removedPath.startsWith('/tmp/.sim-private-input-'))
  expect(removed).toEqual([])
}

describe('provider-effective sandbox lifetimes', () => {
  it('matches E2B second and Daytona minute rounding', () => {
    expect(resolveE2BSandboxLifetimeMs(1001)).toBe(2000)
    expect(resolveDaytonaSandboxLifetimeMs(1001)).toBe(60_000)
  })

  it.each(PROVIDERS)('reports the %s SDK create dispatch time', async (provider) => {
    useProvider(provider)
    const fixture = CONFORMANCE_PROVIDERS[provider]
    const onProviderRequestStarted = vi.fn()

    await resolveProvider().create('code', { lifetimeMs: 60_000, onProviderRequestStarted })

    expect(onProviderRequestStarted).toHaveBeenCalledOnce()
    expect(onProviderRequestStarted).toHaveBeenCalledWith(expect.any(Number))
    expect(onProviderRequestStarted.mock.invocationCallOrder[0]).toBeLessThan(fixture.createdAt())
  })
})

setEnv({
  SANDBOX_PROVIDER: 'e2b',
  PI_SANDBOX_LIFETIME_MS: undefined,
  E2B_ENABLED: 'true',
  E2B_API_KEY: 'test-key',
  E2B_FUNCTION_TEMPLATE_ID: 'sim-function:f47ac10b-58cc-4372-a567-0e02b2c3d479',
  E2B_FUNCTION_TEMPLATE_GENERATION: '1785792000000',
  MOTHERSHIP_E2B_TEMPLATE_ID: 'mothership-shell',
  MOTHERSHIP_E2B_DOC_TEMPLATE_ID: 'mothership-docs',
  E2B_PI_TEMPLATE_ID: 'sim-pi',
  DAYTONA_API_KEY: 'test-key',
  DAYTONA_FUNCTION_SNAPSHOT_ID: '7d9d12d6-5f2a-44df-9cc2-a20203f3813b',
  DAYTONA_SHELL_SNAPSHOT_ID: 'mothership-shell:v1',
  DAYTONA_DOC_SNAPSHOT_ID: 'mothership-docs:v1',
  DAYTONA_PI_SNAPSHOT_ID: 'sim-pi:v1',
  SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
  SANDBOX_K8S_FUNCTION_IMAGE: kubernetesFixture.images.function,
  SANDBOX_K8S_MOTHERSHIP_IMAGE: kubernetesFixture.images.mothership,
  SANDBOX_K8S_DOC_IMAGE: kubernetesFixture.images.doc,
})
const mockEnv = envMock.env

beforeEach(() => {
  vi.resetAllMocks()

  mockE2BCreate.mockResolvedValue({
    sandboxId: 'sb_1',
    runCode: mockE2BRunCode,
    commands: {
      run: mockE2BCommandsRun,
      connect: mockE2BCommandsConnect,
      kill: mockE2BCommandsKill,
    },
    files: {
      getInfo: mockE2BFilesGetInfo,
      read: mockE2BFilesRead,
      remove: mockE2BFilesRemove,
      write: mockE2BFilesWrite,
      list: mockE2BFilesList,
    },
    kill: mockE2BKill,
  })
  mockE2BCommandsRun.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 })
  mockE2BCommandsConnect.mockResolvedValue({
    wait: vi.fn().mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
  })
  mockE2BFilesRemove.mockResolvedValue(undefined)
  mockE2BKill.mockResolvedValue(undefined)
  mockE2BCommandsKill.mockResolvedValue(true)

  mockDaytonaCreate.mockResolvedValue({
    id: 'sb_1',
    codeInterpreter: { runCode: mockInterpreterRunCode },
    process: {
      codeRun: mockProcessCodeRun,
      executeCommand: mockExecuteCommand,
      createSession: mockCreateSession,
      executeSessionCommand: mockExecuteSessionCommand,
      getSessionCommandLogs: mockGetSessionCommandLogs,
      getSessionCommand: mockGetSessionCommand,
      sendSessionCommandInput: mockSendSessionCommandInput,
      deleteSession: mockDeleteSession,
    },
    fs: {
      createFolder: mockCreateFolder,
      deleteFile: mockDeleteFile,
      uploadFile: mockUploadFile,
      downloadFile: mockDownloadFile,
      downloadFileStream: mockDownloadFileStream,
      getFileDetails: mockGetFileDetails,
      listFiles: mockListFiles,
    },
    delete: mockDelete,
  })
  mockExecuteCommand.mockResolvedValue({ result: '', exitCode: 0 })
  mockCreateFolder.mockResolvedValue(undefined)
  mockDeleteFile.mockResolvedValue(undefined)
  mockCreateSession.mockResolvedValue(undefined)
  mockGetSessionCommandLogs.mockResolvedValue(undefined)
  mockDelete.mockResolvedValue(undefined)
  mockResolveSandbox.mockResolvedValue(null)
  mockProvisionRuntime.mockResolvedValue(undefined)
  mockExecuteSessionCommand.mockResolvedValue({ cmdId: 'cmd_1' })
  mockGetSessionCommand.mockResolvedValue({ exitCode: 0 })
  mockSendSessionCommandInput.mockResolvedValue(undefined)

  agentFaults.length = 0
  for (const directory of [OUT_DIR, MOUNT_DIR, OUTPUTS_DIR]) {
    rmSync(directory, { recursive: true, force: true })
  }
})

afterEach(() => kubernetesCluster.reset())

afterAll(async () => {
  rmSync(SANDBOX_DIR, { recursive: true, force: true })
  expect(startedProcessGroups.size).toBeGreaterThan(0)
  await vi.waitFor(() => expect([...startedProcessGroups].filter(processGroupExists)).toEqual([]), {
    timeout: 5_000,
  })
})

/**
 * Budget for a scenario whose subject is not the budget. On the Kubernetes leg it is wall-clock
 * time for a real pod's agent to boot and run the program: 57-270 ms per scenario on an idle
 * laptop, while the CI unit job shares 8 vCPUs among about 7 workers. 1 s left a few times that
 * headroom, enough to fail under load; 5 s leaves about 18 times the slowest. The budget-expiry
 * scenarios keep their own 1 s, which they are meant to exhaust.
 */
const SCENARIO_BUDGET_MS = 5_000

/** Headroom for the note `tailStreamedSandboxOutput` prepends when it truncates. */
const TRUNCATION_NOTE_ALLOWANCE_BYTES = 256

describe.each(PROVIDERS)('sandbox conformance [%s]', (provider) => {
  const fixture = CONFORMANCE_PROVIDERS[provider]
  beforeEach(() => useProvider(provider))

  /**
   * A scenario that needs a provider to report something no program makes a real agent report;
   * `reason` says what. Skipped, under a name carrying the reason, for the agent fixture.
   */
  function itScripted(reason: string, name: string, scenario: () => Promise<void>) {
    if (fixture.scriptsSdk) it(name, scenario)
    else it.skip(`${name} (needs a scripted SDK: ${reason})`, scenario)
  }

  const BUDGET_SPENT_STARTING =
    "a 25 ms budget, which runs out while a real pod's agent is starting"

  it('parses the __SIM_RESULT__ marker and strips it from stdout', async () => {
    const stdout = `hello\n${SIM_RESULT_PREFIX}{"ok":true}`
    fixture.stubCodeRun(stdout)

    const res = await executeInSandbox({
      code: pythonProgram({ stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect(res.result).toEqual({ ok: true })
    expect(res.stdout).toBe('hello')
    expect(res.error).toBeUndefined()
    expect(res.cost).toBeUndefined()
  })

  it('adds provider cost to a metered successful code result', async () => {
    const stdout = `${SIM_RESULT_PREFIX}{"ok":true}`
    fixture.stubCodeRun(stdout)
    // From the real clock: the pod's expiry is stamped from this one and the real agent checks it.
    let now = Date.now()
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => ++now)

    try {
      const res = await executeInSandbox({
        code: pythonProgram({ stdout }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        meterUsage: true,
      })

      expect(res.cost).toEqual({
        input: 0,
        output: 0,
        total: expect.any(Number),
        raw: expect.any(Number),
      })
      if (fixture.billsUsage) expect(res.cost?.total).toBeGreaterThan(0)
      else expect(res.cost?.total).toBe(0)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('adds provider cost to a metered successful shell result', async () => {
    fixture.stubShellCommand('ok', '', 0)
    // From the real clock: the pod's expiry is stamped from this one and the real agent checks it.
    let now = Date.now()
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => ++now)

    try {
      const res = await executeShellInSandbox({
        code: 'printf ok',
        envs: {},
        timeoutMs: SCENARIO_BUDGET_MS,
        meterUsage: true,
      })

      expect(res.cost).toEqual({
        input: 0,
        output: 0,
        total: expect.any(Number),
        raw: expect.any(Number),
      })
      if (fixture.billsUsage) expect(res.cost?.total).toBeGreaterThan(0)
      else expect(res.cost?.total).toBe(0)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('takes the LAST marker so user output cannot shadow the real result', async () => {
    const stdout = `${SIM_RESULT_PREFIX}{"decoy":true}\nnoise\n${SIM_RESULT_PREFIX}{"real":true}`
    fixture.stubCodeRun(stdout)

    const res = await executeInSandbox({
      code: pythonProgram({ stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect(res.result).toEqual({ real: true })
  })

  it('refuses to return a corrupted marker payload', async () => {
    const stdout = `${SIM_RESULT_PREFIX}{"truncated":`
    fixture.stubCodeRun(stdout)

    const res = await executeInSandbox({
      code: pythonProgram({ stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      meterUsage: true,
    })

    expect(res.result).toBeNull()
    expect(res.error).toContain('corrupted in transport')
    expect(res.cost).toBeUndefined()
  })

  it('survives a large single-line payload without chunk corruption', async () => {
    const blob = 'x'.repeat(200_000)
    const stdout = `${SIM_RESULT_PREFIX}${JSON.stringify({ blob })}`
    fixture.stubCodeRun(stdout)

    const res = await executeInSandbox({
      code: pythonProgram({ stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect((res.result as { blob: string }).blob).toHaveLength(200_000)
  })

  it('terminates code execution when streamed process output exceeds the byte budget', async () => {
    const oversized = { repeat: 'x', times: MAX_SANDBOX_PROCESS_OUTPUT_BYTES + 1 }
    fixture.stubStreamedStdoutOnce('x'.repeat(oversized.times))

    const error = await executeInSandbox({
      code: pythonProgram({ stdout: oversized }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      meterUsage: true,
    }).catch((error: unknown) => error)

    expect(error).toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      outputKind: 'process',
      limitBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
    })
    expect(readTrustedSandboxOutputCost(error)).toBeUndefined()
    expect(fixture.teardowns()).toBe(1)
  })

  it('keeps only a diagnostic tail from a caller-consumed stream', async () => {
    const streamed = {
      repeat: 'x',
      times: MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES + 1024,
      suffix: 'TAIL_MARKER',
    }
    fixture.stubPiStdoutOnce(`${'x'.repeat(streamed.times)}${streamed.suffix}`)

    let streamedBytes = 0
    const result = await withPiSandbox({}, (runner) =>
      runner.run(shellProgram({ stdout: streamed }), {
        timeoutMs: SCENARIO_BUDGET_MS,
        onStdout: (chunk) => {
          streamedBytes += chunk.length
        },
      })
    )

    // Delivered in full to the caller...
    expect(streamedBytes).toBeGreaterThan(MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES)
    expect(result.exitCode).toBe(0)
    /** Only a small diagnostic tail is returned after the caller consumes the full live stream. */
    expect(result.stdout).toContain('TAIL_MARKER')
    // The tail plus its truncation note, NOT a multiple of it. A looser bound here passes on both
    // providers even when one returns twice as much as the other, which is the divergence this
    // pair exists to prevent.
    expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(
      MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES + TRUNCATION_NOTE_ALLOWANCE_BYTES
    )
  })

  it('cuts the retained tail identically when a stream ends between one and two tails', async () => {
    // The Daytona appender only collapses once the accumulator passes twice the tail, so a stream
    // finishing inside that band is the case where the two providers can disagree.
    const midBand = 'y'.repeat(Math.floor(MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES * 1.5))
    fixture.stubPiStdoutOnce(midBand)

    const result = await withPiSandbox({}, (runner) =>
      runner.run(shellProgram({ stdout: { repeat: 'y', times: midBand.length } }), {
        timeoutMs: SCENARIO_BUDGET_MS,
        onStdout: () => {},
      })
    )

    expect(Buffer.byteLength(result.stdout)).toBeLessThanOrEqual(
      MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES + TRUNCATION_NOTE_ALLOWANCE_BYTES
    )
    expect(Buffer.byteLength(result.stdout)).toBeLessThan(Buffer.byteLength(midBand))
  })

  it('still bounds a stream the caller does not consume', async () => {
    const oversized = { repeat: 'x', times: MAX_SANDBOX_PROCESS_OUTPUT_BYTES + 1 }
    fixture.stubPiStderrOnce('x'.repeat(oversized.times))

    /** A stdout callback must not exempt unconsumed stderr from the process-output budget. */
    await expect(
      withPiSandbox({}, (runner) =>
        runner.run(shellProgram({ stderr: oversized }), {
          timeoutMs: SCENARIO_BUDGET_MS,
          onStdout: () => {},
        })
      )
    ).rejects.toMatchObject({ code: 'sandbox_output_limit_exceeded', outputKind: 'process' })
  })

  it('normalizes execution errors to the same shape', async () => {
    fixture.stubShellCommand('', 'Traceback...\nValueError: boom', 1)

    const res = await executeInSandbox({
      code: 'raise ValueError("boom")',
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      meterUsage: true,
    })

    expect(res.error).toBe('ValueError: boom')
    expect(res.stdout).toContain('ValueError: boom')
    expect(res.result).toBeNull()
    expect(res.cost).toEqual({
      input: 0,
      output: 0,
      total: expect.any(Number),
      raw: expect.any(Number),
    })
  })

  it('normalizes Python code budget expiry to a typed timeout abort', async () => {
    fixture.stubTimeoutOnce()

    await expect(
      executeInSandbox({
        code: pythonProgram({ sleepSeconds: 30 }),
        language: CodeLanguage.Python,
        timeoutMs: 1000,
      })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
  })

  it('normalizes JavaScript code budget expiry to a typed timeout abort', async () => {
    fixture.stubTimeoutOnce()

    await expect(
      executeInSandbox({
        code: 'await new Promise(() => setInterval(() => {}, 1000))',
        language: CodeLanguage.JavaScript,
        timeoutMs: 1000,
      })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
  })

  it('preserves request cancellation when sandbox teardown rejects code execution', async () => {
    const controller = new AbortController()
    fixture.failNextProcess(new Error('sandbox deleted'), () => {
      controller.abort(new DOMException('user', 'AbortError'))
    })

    await expect(
      executeInSandbox({
        code: 'sleep()',
        language: CodeLanguage.Python,
        timeoutMs: 10_000,
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'user' })
  })

  it('fetches url-mounted files inside the sandbox and never inlines the url', async () => {
    const server = await serveMountedFile(200, 'a,b\n1')
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    try {
      await executeInSandbox({
        code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        sandboxFiles: [{ type: 'url', path: `${MOUNT_DIR}/data/in.csv`, url: server.url }],
      })
    } finally {
      await server.close()
    }

    const [command] = fixture.launchedCommands()
    expect(command).toContain('curl')
    // The presigned URL must travel as an env var, never interpolated into the shell.
    expect(command).not.toContain('presigned')
    fixture.expectCommandEnvironment({ URL: server.url, DST: `${MOUNT_DIR}/data/in.csv` })
  })

  it('throws rather than running user code against a missing mount', async () => {
    const server = await serveMountedFile(404, 'not found')
    fixture.stubMountFetchFailure()

    try {
      await expect(
        executeInSandbox({
          code: pythonProgram({}),
          language: CodeLanguage.Python,
          timeoutMs: SCENARIO_BUDGET_MS,
          sandboxFiles: [{ type: 'url', path: `${MOUNT_DIR}/data/in.csv`, url: server.url }],
        })
      ).rejects.toThrow(/Failed to fetch mounted file/)
    } finally {
      await server.close()
    }
  })

  it('bills a completed run whose harvest produced more files than it can export', async () => {
    // The sandbox executed and was paid for; the refusal is about what the code
    // wrote, so it belongs with the post-completion export failures rather than
    // the provider failures the policy absorbs.
    const harvested = Array.from(
      { length: MAX_SANDBOX_OUTPUT_FILES + 1 },
      (_, index) => `${OUTPUTS_DIR}/file-${index}.txt`
    )
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    fixture.stubOutputDirListing(harvested.map((file) => ({ path: file, size: 1 })))

    const error = await executeInSandbox({
      code: pythonProgram({
        files: Object.fromEntries(harvested.map((file) => [file, 'x'])),
        stdout: `${SIM_RESULT_PREFIX}null`,
      }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxDir: OUTPUTS_DIR,
      meterUsage: true,
    }).catch((error: unknown) => error)

    expect(error).toMatchObject({ code: 'sandbox_output_not_exportable' })
    expect(readTrustedSandboxOutputCost(error)).toEqual({
      input: 0,
      output: 0,
      total: expect.any(Number),
      raw: expect.any(Number),
    })
  })

  it('creates the output directory before user code runs', async () => {
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    fixture.stubCodeRun(stdout)
    fixture.stubOutputDirListing([])

    await executeInSandbox({
      code: pythonProgram({ stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxDir: OUTPUTS_DIR,
    })

    // Regression guard. `outputSandboxDir` is this layer's contract, so this
    // layer has to create the directory: when creation lived in the caller's
    // runtime prologue instead, calling executeInSandbox directly left user
    // code writing into a directory that did not exist, and every write was
    // ENOENT. The sentinel must be written before the code file that runs.
    const writtenPaths = fixture.writes().map((write) => write.path)
    const sentinelIndex = writtenPaths.findIndex((path: string) =>
      path?.includes(`${OUTPUTS_DIR}/.sim-keep`)
    )
    const codeIndex = writtenPaths.findIndex((path: string) => path?.includes('.sim-function-'))
    expect(sentinelIndex).toBeGreaterThanOrEqual(0)
    expect(codeIndex).toBeGreaterThanOrEqual(0)
    expect(sentinelIndex).toBeLessThan(codeIndex)
  })

  it('keeps the directory sentinel out of the harvest', async () => {
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    fixture.stubCodeRun(stdout)
    fixture.stubOutputDirListing([
      { path: `${OUTPUTS_DIR}/${SANDBOX_OUTPUT_DIR_SENTINEL}`, size: 0 },
      { path: `${OUTPUTS_DIR}/real.txt`, size: 4 },
    ])
    fixture.stubOutputFileSizes(4)
    fixture.stubOutputFileRead('real')

    const result = await executeInSandbox({
      code: pythonProgram({ files: { [`${OUTPUTS_DIR}/real.txt`]: 'real' }, stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxDir: OUTPUTS_DIR,
    })

    expect(result.collectedFiles?.map((file) => file.relativePath)).toEqual(['real.txt'])
  })

  it('harvests files written to the output directory', async () => {
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    fixture.stubCodeRun(stdout)
    fixture.stubOutputDirListing([{ path: `${OUTPUTS_DIR}/report.csv`, size: 5 }])
    fixture.stubOutputFileSizes(5)
    fixture.stubOutputFileRead('a,b\n1')

    const result = await executeInSandbox({
      code: pythonProgram({ files: { [`${OUTPUTS_DIR}/report.csv`]: 'a,b\n1' }, stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxDir: OUTPUTS_DIR,
    })

    expect(result.collectedFiles).toEqual([
      {
        path: `${OUTPUTS_DIR}/report.csv`,
        relativePath: 'report.csv',
        // Always base64, so an arbitrary harvested filename can never be
        // decoded as utf8 and silently corrupted.
        contentBase64: Buffer.from('a,b\n1').toString('base64'),
        byteLength: 5,
      },
    ])
  })

  it('excludes directories from the harvest', async () => {
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    fixture.stubCodeRun(stdout)
    fixture.stubOutputDirListing([{ path: `${OUTPUTS_DIR}/nested`, size: 0, kind: 'dir' }])

    const result = await executeInSandbox({
      code: pythonProgram({ directories: [`${OUTPUTS_DIR}/nested`], stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxDir: OUTPUTS_DIR,
    })

    expect(result.collectedFiles).toBeUndefined()
  })

  it('refuses a harvest whose nesting outran the listing depth', async () => {
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    fixture.stubCodeRun(stdout)
    // A directory reported at the traversal limit still holds unlisted files.
    // Returning the shallow ones would drop the rest without a word.
    const deep = Array.from({ length: 12 }, (_, index) => `l${index + 1}`).join('/')
    fixture.stubOutputDirListing([
      { path: `${OUTPUTS_DIR}/shallow.txt`, size: 4 },
      { path: `${OUTPUTS_DIR}/${deep}`, size: 0, kind: 'dir' },
    ])

    await expect(
      executeInSandbox({
        code: pythonProgram({
          files: {
            [`${OUTPUTS_DIR}/shallow.txt`]: 'flat',
            [`${OUTPUTS_DIR}/${deep}/unlisted.txt`]: 'deep',
          },
          stdout,
        }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        outputSandboxDir: OUTPUTS_DIR,
      })
    ).rejects.toThrow(/nested deeper than 12 levels/)
  })

  it('refuses a harvest over the output file count rather than truncating it', async () => {
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    const harvested = Array.from({ length: 21 }, (_, index) => `${OUTPUTS_DIR}/file-${index}.txt`)
    fixture.stubCodeRun(stdout)
    fixture.stubOutputDirListing(harvested.map((file) => ({ path: file, size: 1 })))

    await expect(
      executeInSandbox({
        code: pythonProgram({
          files: Object.fromEntries(harvested.map((file) => [file, 'x'])),
          stdout,
        }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        outputSandboxDir: OUTPUTS_DIR,
      })
    ).rejects.toThrow(/over the 20-file export limit/)
  })

  it('spends one file ceiling across declared and harvested outputs', async () => {
    // The limit is what an execution exports, not what one directory holds, so a
    // request that both declares and harvests cannot take 20 of each.
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    const declared = [`${OUT_DIR}/first.txt`, `${OUT_DIR}/second.txt`]
    const harvested = Array.from(
      { length: MAX_SANDBOX_OUTPUT_FILES - 1 },
      (_, index) => `${OUTPUTS_DIR}/file-${index}.txt`
    )
    fixture.stubCodeRun(stdout)
    fixture.stubOutputFileSizes(1, 1)
    fixture.stubOutputDirListing(harvested.map((file) => ({ path: file, size: 1 })))

    await expect(
      executeInSandbox({
        code: pythonProgram({
          files: Object.fromEntries([...declared, ...harvested].map((file) => [file, 'x'])),
          stdout,
        }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        outputSandboxPaths: declared,
        outputSandboxDir: OUTPUTS_DIR,
      })
    ).rejects.toThrow(/produced 21 files .* over the 20-file export limit/)
  })

  it('does not charge a declared path inside the harvest directory to the ceiling twice', async () => {
    // The directory holds exactly the limit and the request names one of those
    // files. Charging it on both sides would refuse a run exporting 20 files.
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    const harvested = Array.from(
      { length: MAX_SANDBOX_OUTPUT_FILES },
      (_, index) => `${OUTPUTS_DIR}/file-${index}.txt`
    )
    fixture.stubCodeRun(stdout)
    // One inspection for the declared path, then one per file actually read.
    fixture.stubOutputFileSizes(...Array.from({ length: MAX_SANDBOX_OUTPUT_FILES + 1 }, () => 1))
    fixture.stubOutputDirListing(harvested.map((file) => ({ path: file, size: 1 })))
    for (let index = 0; index < MAX_SANDBOX_OUTPUT_FILES; index += 1) {
      fixture.stubOutputFileRead('x')
    }

    const result = await executeInSandbox({
      code: pythonProgram({
        files: Object.fromEntries(harvested.map((file) => [file, 'x'])),
        stdout,
      }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxPath: `${OUTPUTS_DIR}/file-0.txt`,
      outputSandboxDir: OUTPUTS_DIR,
    })

    // Exported once as a declared path, rather than a second time as a harvest.
    expect(Object.keys(result.exportedFiles ?? {})).toEqual([`${OUTPUTS_DIR}/file-0.txt`])
    expect(result.collectedFiles).toHaveLength(MAX_SANDBOX_OUTPUT_FILES - 1)
    expect(result.collectedFiles?.map((file) => file.relativePath)).not.toContain('file-0.txt')
  })

  it('does not list the output directory when no harvest was requested', async () => {
    const stdout = `__SIM_RESULT__=${JSON.stringify('done')}`
    fixture.stubCodeRun(stdout)

    const result = await executeInSandbox({
      code: pythonProgram({ stdout }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect(result.collectedFiles).toBeUndefined()
    expect(fixture.listings()).toBe(0)
  })

  it('materializes private code inputs after dependencies and user files', async () => {
    const privateText = 'line one\n"quoted"\\slash\0tail'
    const privateBytes = Uint8Array.from([0, 10, 34, 92, 255]).buffer
    mockResolveSandbox.mockResolvedValue({
      id: 'sbx-private-code',
      name: 'private-code',
      language: CodeLanguage.Python,
      dependencies: ['requests'],
      strategy: 'runtime',
      envs: {
        PRIVATE_TEXT_PATH: 'selected-text-path',
        PRIVATE_BYTES_PATH: 'selected-bytes-path',
        SELECTED_ONLY: 'selected-value',
      },
    })
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    await executeInSandbox({
      code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: 60_000,
      sandboxFiles: [{ path: `${MOUNT_DIR}/user-input.txt`, content: 'user-input' }],
      privateInputs: [
        { environmentVariable: 'PRIVATE_TEXT_PATH', content: privateText },
        { environmentVariable: 'PRIVATE_BYTES_PATH', content: privateBytes },
      ],
    })

    const writes = capturedSandboxWrites(fixture)
    const userWrite = writes.find((write) => write.path === `${MOUNT_DIR}/user-input.txt`)
    const privateWrites = writes.filter((write) =>
      /^\/tmp\/\.sim-private-input-[A-Za-z0-9_-]+-[01]$/.test(write.path)
    )
    const privateTextWrite = privateWrites.find((write) => write.path.endsWith('-0'))
    const privateBytesWrite = privateWrites.find((write) => write.path.endsWith('-1'))
    expect(userWrite).toBeDefined()
    expect(privateWrites).toHaveLength(2)
    expect(privateTextWrite).toBeDefined()
    expect(privateBytesWrite).toBeDefined()
    expect(sandboxWriteBuffer(userWrite?.content).toString()).toBe('user-input')
    expect(privateTextWrite?.path).not.toBe(privateBytesWrite?.path)
    expect(sandboxWriteBuffer(privateTextWrite?.content)).toEqual(Buffer.from(privateText))
    expect(sandboxWriteBuffer(privateBytesWrite?.content)).toEqual(Buffer.from(privateBytes))

    const expectedEnvironment = {
      PRIVATE_TEXT_PATH: privateTextWrite?.path,
      PRIVATE_BYTES_PATH: privateBytesWrite?.path,
      SELECTED_ONLY: 'selected-value',
    }
    const { launchedAt: executionOrder } = fixture.expectCommandEnvironment(
      expectedEnvironment,
      privateText
    )
    expect(mockProvisionRuntime.mock.invocationCallOrder[0]).toBeLessThan(userWrite?.order ?? 0)
    expect(userWrite?.order).toBeLessThan(privateTextWrite?.order ?? 0)
    expect(privateBytesWrite?.order).toBeLessThan(executionOrder)
    expectPrivateInputsUseSandboxTeardown(fixture)
    expect(fixture.teardowns()).toBe(1)
  })

  it('passes private shell input paths after selected and caller environment values', async () => {
    const privateContent = 'quoted heredoc\nwith \0 and "quotes"'
    mockResolveSandbox.mockResolvedValue({
      id: 'sbx-private-shell',
      name: 'private-shell',
      language: CodeLanguage.Shell,
      dependencies: ['jq'],
      strategy: 'runtime',
      envs: {
        PRIVATE_HEREDOC_PATH: 'selected-path',
        SELECTED_ONLY: 'selected-value',
      },
    })
    fixture.stubShellCommand('', '', 0)

    await executeShellInSandbox({
      code: 'cat "$PRIVATE_HEREDOC_PATH"',
      envs: {
        PRIVATE_HEREDOC_PATH: 'caller-path',
        CALLER_ONLY: 'caller-value',
      },
      timeoutMs: 60_000,
      sandboxFiles: [{ path: `${MOUNT_DIR}/shell-user-input.txt`, content: 'shell-user-input' }],
      privateInputs: [{ environmentVariable: 'PRIVATE_HEREDOC_PATH', content: privateContent }],
    })

    const writes = capturedSandboxWrites(fixture)
    const userWrite = writes.find((write) => write.path === `${MOUNT_DIR}/shell-user-input.txt`)
    const privateWrite = writes.find((write) =>
      /^\/tmp\/\.sim-private-input-[A-Za-z0-9_-]+-0$/.test(write.path)
    )
    expect(userWrite).toBeDefined()
    expect(privateWrite).toBeDefined()
    expect(sandboxWriteBuffer(userWrite?.content).toString()).toBe('shell-user-input')
    expect(sandboxWriteBuffer(privateWrite?.content)).toEqual(Buffer.from(privateContent))
    expect(mockProvisionRuntime.mock.invocationCallOrder[0]).toBeLessThan(userWrite?.order ?? 0)
    expect(userWrite?.order).toBeLessThan(privateWrite?.order ?? 0)

    const { deliveredAt, launchedAt } = fixture.expectCommandEnvironment(
      {
        PRIVATE_HEREDOC_PATH: privateWrite?.path,
        SELECTED_ONLY: 'selected-value',
        CALLER_ONLY: 'caller-value',
      },
      privateContent
    )
    expect(privateWrite?.order).toBeLessThan(deliveredAt)
    expect(deliveredAt).toBeLessThanOrEqual(launchedAt)
    expectPrivateInputsUseSandboxTeardown(fixture)
    expect(fixture.teardowns()).toBe(1)
  })

  it('tears down without running code when private input materialization is aborted', async () => {
    const controller = new AbortController()
    fixture.replaceNextWrite(() => {
      controller.abort(new DOMException('private input cancelled', 'AbortError'))
    })

    await expect(
      executeInSandbox({
        code: 'x',
        language: CodeLanguage.Python,
        timeoutMs: 10_000,
        signal: controller.signal,
        privateInputs: [{ environmentVariable: 'PRIVATE_INPUT_PATH', content: 'private' }],
      })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'private input cancelled' })

    expectPrivateInputsUseSandboxTeardown(fixture)

    expect(fixture.launches()).toBe(0)
    expect(fixture.teardowns()).toBe(1)
  })

  it('tears down without running code when a private input write fails', async () => {
    const writeError = new Error('private input write failed')
    fixture.failNextWrite(writeError)

    await expect(
      executeInSandbox({
        code: 'x',
        language: CodeLanguage.Python,
        timeoutMs: 10_000,
        privateInputs: [{ environmentVariable: 'PRIVATE_INPUT_PATH', content: 'private' }],
      })
    ).rejects.toBe(writeError)

    expectPrivateInputsUseSandboxTeardown(fixture)

    expect(fixture.launches()).toBe(0)
    expect(fixture.teardowns()).toBe(1)
  })

  it.each(['code', 'shell'])(
    'uses one-shot sandbox teardown for failed private uploads before %s can start',
    async (kind) => {
      fixture.failNextWrite(new Error('Upload acknowledgement lost'), { after: 1 })
      const request = {
        code: 'must not execute',
        timeoutMs: 10_000,
        privateInputs: [
          { environmentVariable: 'FIRST', content: 'first' },
          { environmentVariable: 'SECOND', content: 'second' },
        ],
      }
      await expect(
        kind === 'code'
          ? executeInSandbox({ ...request, language: CodeLanguage.Python })
          : executeShellInSandbox({ ...request, envs: {} })
      ).rejects.toThrow('Upload acknowledgement lost')
      expectPrivateInputsUseSandboxTeardown(fixture)
      expect(fixture.teardowns()).toBe(1)
      expect(fixture.launches()).toBe(0)
    }
  )

  it.each(['code', 'shell'])(
    'preserves the one-shot %s environment when collecting exported files',
    async (kind) => {
      const outputSandboxDir = `${OUTPUTS_DIR}/call-specific`
      if (kind === 'code') fixture.stubCodeRun(`${SIM_RESULT_PREFIX}true`)
      else fixture.stubShellCommand('', '', 0)
      fixture.stubOutputDirListing([])
      const code =
        kind === 'code' ? pythonProgram({ stdout: `${SIM_RESULT_PREFIX}true` }) : 'export'
      const request = { code, outputSandboxDir, timeoutMs: 10_000 }
      if (kind === 'code') await executeInSandbox({ ...request, language: CodeLanguage.Python })
      else await executeShellInSandbox({ ...request, envs: { SIM_OUTPUT_DIR: 'caller-override' } })
      if (kind === 'shell') {
        fixture.expectCommandEnvironment({ SIM_OUTPUT_DIR: 'caller-override' })
      } else {
        fixture.expectCommandEnvironmentLacks('SIM_OUTPUT_DIR')
      }
    }
  )

  it('treats a non-JSON shell marker as a plain string, not corruption', async () => {
    const stdout = `${SIM_RESULT_PREFIX}PLAIN_STATUS`
    fixture.stubShellCommand(stdout, '', 0)

    const res = await executeShellInSandbox({
      code: shellProgram({ stdout }),
      envs: {},
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect(res.result).toBe('PLAIN_STATUS')
    expect(res.error).toBeUndefined()
  })

  it('returns ordinary successful shell output through stdout', async () => {
    const stdout = 'Client Version: v1.36.3\nKustomize Version: v5.7.1'
    fixture.stubShellCommand(stdout, '', 0)

    const res = await executeShellInSandbox({
      code: shellProgram({ stdout }),
      envs: {},
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect(res.result).toBeNull()
    expect(res.stdout).toBe(stdout)
    expect(res.error).toBeUndefined()
  })

  it('surfaces the real command output as the error, not a generic message', async () => {
    /**
     * E2B populates stderr. Daytona merges both streams into stdout, so failures
     * must fall back to stdout instead of displaying only a generic exit code.
     */
    fixture.stubShellCommand(fixture.mergesStderrIntoStdout ? 'boom detail' : '', 'boom detail', 3)

    const res = await executeShellInSandbox({
      code: shellProgram({ stderr: 'boom detail', exitCode: 3 }),
      envs: {},
      timeoutMs: SCENARIO_BUDGET_MS,
      meterUsage: true,
    })

    expect(res.result).toBeNull()
    expect(res.error).toContain('boom detail')
    expect(res.stdout).toContain('boom detail')
    expect(res.cost).toEqual({
      input: 0,
      output: 0,
      total: expect.any(Number),
      raw: expect.any(Number),
    })
  })

  it("leads a failed command's error with its exit code and the signal it stands for", async () => {
    const warning = 'Warning: You are sending unauthenticated requests to the HF Hub.'
    fixture.stubShellCommand(fixture.mergesStderrIntoStdout ? warning : '', warning, 137)

    const res = await executeShellInSandbox({
      code: shellProgram({ stderr: warning, exitCode: 137 }),
      envs: {},
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect(res.error).toBe(
      `Process exited with code 137 (the exit code of SIGKILL, usually out of memory): ${warning}`
    )
    expect(res.stdout).toContain(warning)
  })

  it('terminates shell execution when streamed process output exceeds the byte budget', async () => {
    const oversized = { repeat: 'x', times: MAX_SANDBOX_PROCESS_OUTPUT_BYTES + 1 }
    fixture.stubStreamedStdoutOnce('x'.repeat(oversized.times))

    await expect(
      executeShellInSandbox({
        code: shellProgram({ stdout: oversized }),
        envs: {},
        timeoutMs: SCENARIO_BUDGET_MS,
      })
    ).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      outputKind: 'process',
      limitBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
    })
    expect(fixture.teardowns()).toBe(1)
  })

  it('normalizes shell command budget expiry to a typed timeout abort', async () => {
    fixture.stubTimeoutOnce()

    await expect(
      executeShellInSandbox({ code: 'sleep 30', envs: {}, timeoutMs: 1000 })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
  })

  it('preserves a user process exit code 124 as an ordinary failure', async () => {
    fixture.stubShellCommand('user selected exit 124', '', 124)

    const result = await executeShellInSandbox({
      code: shellProgram({ stdout: 'user selected exit 124', exitCode: 124 }),
      envs: {},
      timeoutMs: 10_000,
    })

    expect(result.error).toContain('user selected exit 124')
    expect(result.stdout).toContain('user selected exit 124')
  })

  it('preserves code-runner exit 124 as an ordinary execution error', async () => {
    fixture.stubShellCommand('', 'IntentionalError: user exit 124', 124)

    const result = await executeInSandbox({
      code: pythonProgram({ stderr: 'IntentionalError: user exit 124', exitCode: 124 }),
      language: CodeLanguage.Python,
      timeoutMs: 10_000,
    })

    expect(result.error).toBe('IntentionalError: user exit 124')
    expect(result.stdout).toContain('IntentionalError: user exit 124')
  })

  itScripted(
    'a timed-out result that arrives after the caller aborted',
    'classifies an abort observed after a shell command instead of returning a provider error',
    async () => {
      const controller = new AbortController()
      fixture.stubTimedOutProcessAfterOnce(() => {
        controller.abort(new DOMException('user', 'AbortError'))
      })

      await expect(
        executeShellInSandbox({
          code: 'sleep 10',
          envs: {},
          timeoutMs: 10_000,
          signal: controller.signal,
        })
      ).rejects.toMatchObject({ name: 'AbortError', message: 'user' })
    }
  )

  it('exports binary output files as base64', async () => {
    const report = `${OUT_DIR}/report.xlsx`
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    fixture.stubOutputFileSizes(6, 6)
    fixture.stubOutputFileRead('BASE64')

    const res = await executeInSandbox({
      code: pythonProgram({ files: { [report]: 'BASE64' }, stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxPath: report,
    })

    expect(res.exportedFileContent).toBe('QkFTRTY0')
    expect(res.exportedFiles).toEqual({ [report]: 'QkFTRTY0' })
  })

  it('rejects an oversized output before reading provider file bytes', async () => {
    const report = `${OUT_DIR}/report.txt`
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    fixture.stubOutputFileSizes(MAX_SANDBOX_OUTPUT_BYTES + 1)

    const error = await executeInSandbox({
      code: pythonProgram({
        files: { [report]: { repeat: 'x', times: MAX_SANDBOX_OUTPUT_BYTES + 1 } },
        stdout: `${SIM_RESULT_PREFIX}null`,
      }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxPath: report,
      meterUsage: true,
    }).catch((error: unknown) => error)

    expect(error).toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      attemptedBytes: MAX_SANDBOX_OUTPUT_BYTES + 1,
      limitBytes: MAX_SANDBOX_OUTPUT_BYTES,
    })
    expect(readTrustedSandboxOutputCost(error)).toEqual({
      input: 0,
      output: 0,
      total: expect.any(Number),
      raw: expect.any(Number),
    })

    expect(fixture.reads()).toBe(0)
  })

  it('rejects cumulative output size before reading any provider file bytes', async () => {
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    const fileSize = MAX_SANDBOX_OUTPUT_BYTES / 2 + 1
    const declared = [`${OUT_DIR}/first.txt`, `${OUT_DIR}/second.txt`]
    fixture.stubOutputFileSizes(fileSize, fileSize)

    await expect(
      executeInSandbox({
        code: pythonProgram({
          files: Object.fromEntries(
            declared.map((file) => [file, { repeat: 'x', times: fileSize }])
          ),
          stdout: `${SIM_RESULT_PREFIX}null`,
        }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        outputSandboxPaths: declared,
      })
    ).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      attemptedBytes: fileSize * 2,
      limitBytes: MAX_SANDBOX_OUTPUT_BYTES,
    })

    expect(fixture.reads()).toBe(0)
  })

  itScripted(
    'a file that grows between its inspection and its read',
    'enforces the file limit while reading when a file grows after inspection',
    async () => {
      fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
      fixture.stubOutputFileSizes(1, 1)
      fixture.stubOutputFileRead(Buffer.alloc(MAX_SANDBOX_OUTPUT_BYTES + 1, 97))

      await expect(
        executeInSandbox({
          code: 'x',
          language: CodeLanguage.Python,
          timeoutMs: SCENARIO_BUDGET_MS,
          outputSandboxPath: '/out/growing.txt',
        })
      ).rejects.toMatchObject({
        code: 'sandbox_output_limit_exceeded',
        attemptedBytes: MAX_SANDBOX_OUTPUT_BYTES + 1,
        limitBytes: MAX_SANDBOX_OUTPUT_BYTES,
      })
    }
  )

  it('rejects symlinks and other non-regular output paths', async () => {
    const nonRegular = `${OUT_DIR}/link.txt`
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    fixture.stubNonRegularOutputFile()

    const error = await executeInSandbox({
      code: pythonProgram({ fifos: [nonRegular], stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxPath: nonRegular,
      meterUsage: true,
    }).catch((error: unknown) => error)

    expect(error).toMatchObject({ code: 'sandbox_output_file_invalid' })
    expect(readTrustedSandboxOutputCost(error)).toEqual({
      input: 0,
      output: 0,
      total: expect.any(Number),
      raw: expect.any(Number),
    })
    expect(fixture.reads()).toBe(0)
  })

  it.each(['oversized', 'non-regular'] as const)(
    'retains metered shell cost for a completed execution with %s output',
    async (failure) => {
      const output = `${OUT_DIR}/result.txt`
      fixture.stubShellCommand('', '', 0)
      if (failure === 'oversized') {
        fixture.stubOutputFileSizes(MAX_SANDBOX_OUTPUT_BYTES + 1)
      } else {
        fixture.stubNonRegularOutputFile()
      }

      const error = await executeShellInSandbox({
        code: shellProgram(
          failure === 'oversized'
            ? { files: { [output]: { repeat: 'x', times: MAX_SANDBOX_OUTPUT_BYTES + 1 } } }
            : { fifos: [output] }
        ),
        envs: {},
        timeoutMs: SCENARIO_BUDGET_MS,
        outputSandboxPath: output,
        meterUsage: true,
      }).catch((error: unknown) => error)

      expect(error).toMatchObject({
        code:
          failure === 'oversized' ? 'sandbox_output_limit_exceeded' : 'sandbox_output_file_invalid',
      })
      expect(readTrustedSandboxOutputCost(error)).toEqual({
        input: 0,
        output: 0,
        total: expect.any(Number),
        raw: expect.any(Number),
      })
    }
  )

  it('does not attach cost to a generic provider failure during output collection', async () => {
    const output = `${OUT_DIR}/result.txt`
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    fixture.stubOutputFileSizes(1, 1)
    const failure = new Error('provider file read failed')
    fixture.failNextRead(failure)

    const error = await executeInSandbox({
      code: pythonProgram({ files: { [output]: 'x' }, stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxPath: output,
      meterUsage: true,
    }).catch((error: unknown) => error)

    expect(error).toBe(failure)
    expect(readTrustedSandboxOutputCost(error)).toBeUndefined()
  })

  it('does not attach cost to a generic provider failure during output inspection', async () => {
    const output = `${OUT_DIR}/result.txt`
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    const failure = new Error('provider file metadata failed')
    fixture.failNextInspect(failure)

    const error = await executeInSandbox({
      code: pythonProgram({ files: { [output]: 'x' }, stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      outputSandboxPath: output,
      meterUsage: true,
    }).catch((error: unknown) => error)

    expect(error).toBe(failure)
    expect(readTrustedSandboxOutputCost(error)).toBeUndefined()
  })

  it('does not return code results when cancellation arrives during output collection', async () => {
    const controller = new AbortController()
    const report = `${OUT_DIR}/report.txt`
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    fixture.stubOutputFileSizes(6, 6)
    fixture.stubOutputFileRead('report', () => {
      controller.abort(new DOMException('user', 'AbortError'))
    })

    await expect(
      executeInSandbox({
        code: pythonProgram({ files: { [report]: 'report' }, stdout: `${SIM_RESULT_PREFIX}null` }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        outputSandboxPath: report,
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'user' })
  })

  it('does not return shell results when cancellation arrives during output collection', async () => {
    const controller = new AbortController()
    const report = `${OUT_DIR}/report.txt`
    fixture.stubShellCommand('', '', 0)
    fixture.stubOutputFileSizes(6, 6)
    fixture.stubOutputFileRead('report', () => {
      controller.abort(new DOMException('user', 'AbortError'))
    })

    await expect(
      executeShellInSandbox({
        code: shellProgram({ files: { [report]: 'report' } }),
        envs: {},
        timeoutMs: SCENARIO_BUDGET_MS,
        outputSandboxPath: report,
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'user' })
  })

  it('enforces the wall-clock budget while creating the sandbox', async () => {
    const releaseCreate = fixture.stallNextCreate()

    await expect(
      executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 25 })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })

    releaseCreate()
    await vi.waitFor(
      () => {
        expect(fixture.teardowns()).toBe(1)
      },
      { timeout: 5_000 }
    )
  })

  itScripted(
    BUDGET_SPENT_STARTING,
    'enforces the wall-clock budget while materializing mounted files',
    async () => {
      fixture.stallNextWrite()

      await expect(
        executeInSandbox({
          code: 'x',
          language: CodeLanguage.Python,
          timeoutMs: 25,
          sandboxFiles: [{ path: `${MOUNT_DIR}/input.txt`, content: 'input' }],
        })
      ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
      expect(fixture.teardowns()).toBe(1)
    }
  )

  itScripted(
    BUDGET_SPENT_STARTING,
    'enforces the wall-clock budget while writing provider runtime files',
    async () => {
      fixture.stallNextWrite()

      await expect(
        executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 25 })
      ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
      expect(fixture.teardowns()).toBe(1)
    }
  )

  itScripted(
    BUDGET_SPENT_STARTING,
    'enforces the wall-clock budget while provisioning dependencies',
    async () => {
      mockResolveSandbox.mockResolvedValue({
        id: 'sbx-budget',
        name: 'budget',
        language: CodeLanguage.Python,
        dependencies: ['requests'],
        strategy: 'runtime',
      })
      mockProvisionRuntime.mockImplementationOnce(() => new Promise<void>(() => {}))

      await expect(
        executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 25 })
      ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
      expect(fixture.teardowns()).toBe(1)
    }
  )

  itScripted(
    BUDGET_SPENT_STARTING,
    'enforces the wall-clock budget while collecting output files',
    async () => {
      fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
      fixture.stallNextInspect()

      await expect(
        executeInSandbox({
          code: 'x',
          language: CodeLanguage.Python,
          timeoutMs: 25,
          outputSandboxPath: `${OUT_DIR}/report.txt`,
        })
      ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
      expect(fixture.teardowns()).toBe(1)
    }
  )

  it('always kills the sandbox, even when execution throws', async () => {
    fixture.failProcesses(new Error('kaboom'))

    await expect(
      executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: SCENARIO_BUDGET_MS })
    ).rejects.toThrow('kaboom')

    expect(fixture.teardowns()).toBe(1)
  })

  it('records a bounded metric when best-effort teardown fails', async () => {
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    fixture.failNextTeardown(new Error('teardown failed'))

    await executeInSandbox({
      code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    expect(mockRecordSandboxTeardownFailure).toHaveBeenCalledWith({
      provider,
      reason: 'cleanup',
    })
    expect(fixture.teardowns()).toBe(2)
  })
})

describe('E2B streamed output safety', () => {
  it('bounds callback-delivered output that the E2B SDK also retains', async () => {
    useProvider('e2b')
    mockE2BCommandsRun.mockImplementationOnce(async (_command, options) => {
      return {
        pid: 41,
        wait: async () => {
          options.onStdout?.('1234')
          options.onStdout?.('56789')
          return { stdout: '123456789', stderr: '', exitCode: 0 }
        },
      }
    })

    const streamed: string[] = []
    const sandbox = await e2bProvider.create('pi')

    await expect(
      sandbox.runCommand('pi run', {
        timeoutMs: 1000,
        maxOutputBytes: 8,
        onStdout: (chunk) => streamed.push(chunk),
      })
    ).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      outputKind: 'process',
      attemptedBytes: 9,
      limitBytes: 8,
    })
    expect(streamed).toEqual(['1234'])
    expect(mockE2BCommandsKill).not.toHaveBeenCalled()
    expect(mockE2BKill).toHaveBeenCalledTimes(1)
  })
})

describe('provider stream recovery', () => {
  it('fails an at-most-once E2B run closed when its output stream disconnects', async () => {
    const wait = vi.fn().mockRejectedValueOnce(new Error('stream disconnected'))
    mockE2BCommandsRun.mockResolvedValueOnce({ pid: 42, wait })
    const sandbox = await e2bProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
    ).rejects.toMatchObject({
      name: 'SandboxLaunchIndeterminateError',
      retryable: false,
      code: 'sandbox_launch_indeterminate',
    })

    expect(mockE2BCommandsRun).toHaveBeenCalledTimes(1)
    expect(mockE2BCommandsConnect).not.toHaveBeenCalled()
  })

  it('forwards E2B output received after reconnecting to the exact process', async () => {
    const wait = vi.fn().mockRejectedValueOnce(new Error('stream disconnected'))
    mockE2BCommandsRun.mockImplementationOnce(async (_command, options) => {
      options.onStdout?.('before')
      return { pid: 42, wait }
    })
    mockE2BCommandsConnect.mockImplementationOnce(async (_pid, options) => {
      options.onStdout?.('after')
      options.onStderr?.('warning')
      return {
        wait: vi.fn().mockResolvedValue({ stdout: 'after', stderr: 'warning', exitCode: 0 }),
      }
    })
    const sandbox = await e2bProvider.create('code')
    const stdout: string[] = []
    const stderr: string[] = []

    await expect(
      sandbox.runCommand('node function.js', {
        timeoutMs: 1000,
        onStdout: (chunk) => stdout.push(chunk),
        onStderr: (chunk) => stderr.push(chunk),
      })
    ).resolves.toMatchObject({ stdout: 'beforeafter', stderr: 'warning', exitCode: 0 })

    expect(stdout).toEqual(['before', 'after'])
    expect(stderr).toEqual(['warning'])
    expect(mockE2BCommandsRun).toHaveBeenCalledTimes(1)
    expect(mockE2BCommandsConnect).toHaveBeenCalledWith(42, expect.any(Object))
  })

  it('bounds E2B output received while reconnecting to the exact process', async () => {
    const wait = vi.fn().mockRejectedValueOnce(new Error('stream disconnected'))
    mockE2BCommandsRun.mockResolvedValueOnce({ pid: 42, wait })
    mockE2BCommandsConnect.mockImplementationOnce(async (_pid, options) => {
      options.onStdout?.('12345')
      return { wait: vi.fn() }
    })
    const sandbox = await e2bProvider.create('code')

    await expect(
      sandbox.runCommand('pi run', {
        timeoutMs: 1000,
        maxOutputBytes: 4,
      })
    ).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      attemptedBytes: 5,
      limitBytes: 4,
    })
    expect(mockE2BCommandsRun).toHaveBeenCalledTimes(1)
    expect(mockE2BCommandsConnect).toHaveBeenCalledTimes(1)
    expect(mockE2BCommandsKill).not.toHaveBeenCalled()
    expect(mockE2BKill).toHaveBeenCalledTimes(1)
  })

  it('marks an ambiguous E2B start as indeterminate without retrying', async () => {
    mockE2BCommandsRun.mockRejectedValueOnce(new Error('connection reset during start'))
    const sandbox = await e2bProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
    ).rejects.toMatchObject({
      name: 'SandboxLaunchIndeterminateError',
      retryable: false,
      code: 'sandbox_launch_indeterminate',
    })
    expect(mockE2BCommandsRun).toHaveBeenCalledTimes(1)
    expect(mockE2BCommandsConnect).not.toHaveBeenCalled()
  })

  it('reattaches to the exact Daytona session command after a stream disconnect', async () => {
    mockGetSessionCommandLogs
      .mockRejectedValueOnce(new Error('stream disconnected'))
      .mockImplementationOnce(
        async (_sessionId: string, _commandId: string, onStdout: (chunk: string) => void) => {
          onStdout('__SIM_DAYTONA_STREAM_READY__\ndone')
        }
      )
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
    ).resolves.toMatchObject({ stdout: 'done', exitCode: 0 })

    expect(mockExecuteSessionCommand).toHaveBeenCalledTimes(1)
    expect(mockExecuteSessionCommand.mock.calls[0]?.[1]).toMatchObject({
      runAsync: true,
      suppressInputEcho: true,
    })
    expect(mockGetSessionCommandLogs).toHaveBeenCalledTimes(2)
    expect(mockGetSessionCommand).toHaveBeenCalledWith(expect.any(String), 'cmd_1')
  })

  it('fails an at-most-once Daytona run closed when final status has no exit code', async () => {
    mockGetSessionCommand.mockResolvedValueOnce({})
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
    ).rejects.toMatchObject({
      name: 'SandboxLaunchIndeterminateError',
      retryable: false,
      code: 'sandbox_launch_indeterminate',
    })
  })

  it('fails an at-most-once Daytona run closed when its readiness handshake never completes', async () => {
    mockGetSessionCommandLogs.mockResolvedValueOnce(undefined)
    mockGetSessionCommand.mockResolvedValueOnce({ exitCode: 78 })
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
    ).rejects.toMatchObject({
      name: 'SandboxLaunchIndeterminateError',
      retryable: false,
      code: 'sandbox_launch_indeterminate',
    })
    expect(mockSendSessionCommandInput).not.toHaveBeenCalled()
  })

  it('fails an at-most-once Daytona run closed when final status lookup fails', async () => {
    mockGetSessionCommand.mockRejectedValueOnce(new Error('control plane unavailable'))
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
    ).rejects.toMatchObject({
      name: 'SandboxLaunchIndeterminateError',
      retryable: false,
      code: 'sandbox_launch_indeterminate',
    })
  })

  it('preserves a pre-dispatch Daytona failure for at-most-once runs', async () => {
    const failure = new Error('session unavailable')
    mockCreateSession.mockRejectedValueOnce(failure)
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
    ).rejects.toBe(failure)
    expect(mockExecuteSessionCommand).not.toHaveBeenCalled()
  })

  it('keeps the original Daytona deadline while recovering a disconnected stream', async () => {
    mockGetSessionCommandLogs
      .mockRejectedValueOnce(new Error('stream disconnected'))
      .mockImplementationOnce(() => new Promise<void>(() => {}))
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', { timeoutMs: 25, atMostOnce: true })
    ).resolves.toMatchObject({ exitCode: 124, timedOut: true })

    expect(mockExecuteSessionCommand).toHaveBeenCalledTimes(1)
    expect(mockGetSessionCommandLogs).toHaveBeenCalledTimes(2)
    expect(mockGetSessionCommand).not.toHaveBeenCalled()
    expect(mockDeleteSession).toHaveBeenCalledTimes(1)
  })

  it('preserves a legitimate leading newline in Daytona stdout', async () => {
    mockGetSessionCommandLogs.mockImplementationOnce(
      async (_sessionId: string, _commandId: string, onStdout: (chunk: string) => void) => {
        onStdout('__SIM_DAYTONA_STREAM_READY__\n')
        onStdout('\nhello')
      }
    )
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('printf "\\nhello"', { timeoutMs: 1000, atMostOnce: true })
    ).resolves.toMatchObject({ stdout: '\nhello', exitCode: 0 })
  })

  it('bounds Daytona output replayed while reconnecting to the exact command', async () => {
    mockGetSessionCommandLogs
      .mockRejectedValueOnce(new Error('stream disconnected'))
      .mockImplementationOnce(
        async (_sessionId: string, _commandId: string, onStdout: (chunk: string) => void) => {
          onStdout('__SIM_DAYTONA_STREAM_READY__\n12345')
        }
      )
    const sandbox = await daytonaProvider.create('code')

    await expect(
      sandbox.runCommand('node function.js', {
        timeoutMs: 1000,
        maxOutputBytes: 4,
        atMostOnce: true,
      })
    ).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      attemptedBytes: 5,
      limitBytes: 4,
    })
    expect(mockExecuteSessionCommand).toHaveBeenCalledTimes(1)
    expect(mockGetSessionCommandLogs).toHaveBeenCalledTimes(2)
  })

  it('does not redeliver callback-consumed Daytona output beyond the retained diagnostic tail', async () => {
    const beforeDisconnect = 'x'.repeat(MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES * 2)
    mockGetSessionCommandLogs
      .mockImplementationOnce(
        async (_sessionId: string, _commandId: string, onStdout: (chunk: string) => void) => {
          onStdout('__SIM_DAYTONA_STREAM_READY__\n')
          onStdout(beforeDisconnect)
          throw new Error('stream disconnected')
        }
      )
      .mockImplementationOnce(
        async (_sessionId: string, _commandId: string, onStdout: (chunk: string) => void) => {
          onStdout(`__SIM_DAYTONA_STREAM_READY__\n${beforeDisconnect}after`)
        }
      )
    const sandbox = await daytonaProvider.create('code')
    const stdout: string[] = []

    await expect(
      sandbox.runCommand('node function.js', {
        timeoutMs: 1000,
        atMostOnce: true,
        onStdout: (chunk) => stdout.push(chunk),
      })
    ).resolves.toMatchObject({ stdout: expect.stringContaining('after'), exitCode: 0 })

    expect(stdout.join('')).toBe(`${beforeDisconnect}after`)
    expect(mockExecuteSessionCommand).toHaveBeenCalledTimes(1)
    expect(mockGetSessionCommandLogs).toHaveBeenCalledTimes(2)
  })

  it.each([{}, null, undefined])(
    'marks a Daytona start without a command identity as indeterminate',
    async (started) => {
      mockExecuteSessionCommand.mockResolvedValueOnce(started)
      const sandbox = await daytonaProvider.create('code')

      await expect(
        sandbox.runCommand('node function.js', { timeoutMs: 1000, atMostOnce: true })
      ).rejects.toMatchObject({
        name: 'SandboxLaunchIndeterminateError',
        retryable: false,
        code: 'sandbox_launch_indeterminate',
      })
      expect(mockExecuteSessionCommand).toHaveBeenCalledTimes(1)
    }
  )
})

describe('custom dependency sets', () => {
  it.each(PROVIDERS)('honors imageRef for code executions [%s]', async (provider) => {
    useProvider(provider)
    const fixture = CONFORMANCE_PROVIDERS[provider]
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    mockResolveSandbox.mockResolvedValue({
      id: 'sbx-1',
      name: 'etl',
      language: CodeLanguage.Python,
      dependencies: ['pandas'],
      strategy: 'prebuilt',
      imageRef: 'sim-sbx-abc',
    })

    await executeInSandbox({
      code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      workspaceId: 'ws-1',
      sandboxId: 'sbx-1',
    })

    fixture.expectCreatedWithImage('sim-sbx-abc')
  })

  it.each(PROVIDERS)('refuses to let a sandbox displace the doc image [%s]', async (provider) => {
    useProvider(provider)
    const fixture = CONFORMANCE_PROVIDERS[provider]
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    // Even if resolution somehow yields a ref, the provider gates on the kind.
    mockResolveSandbox.mockResolvedValue({
      id: 'sbx-1',
      name: 'etl',
      language: CodeLanguage.Python,
      dependencies: ['pandas'],
      strategy: 'prebuilt',
      imageRef: 'sim-sbx-abc',
    })

    await executeInSandbox({
      code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
      sandboxKind: 'doc',
      workspaceId: 'ws-1',
      sandboxId: 'sbx-1',
    })

    fixture.expectCreatedWithImage(fixture.images.doc)
  })

  it.each(PROVIDERS)(
    'spends the runtime install out of the caller budget, not on top of it [%s]',
    async (provider) => {
      useProvider(provider)
      const fixture = CONFORMANCE_PROVIDERS[provider]
      fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
      mockResolveSandbox.mockResolvedValue({
        id: 'sbx-1',
        name: 'etl',
        language: CodeLanguage.Python,
        dependencies: ['pandas'],
        strategy: 'runtime',
      })

      // Well under the 240s ceiling, so the caller's budget is what binds.
      await executeInSandbox({
        code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
        language: CodeLanguage.Python,
        timeoutMs: 60_000,
        workspaceId: 'ws-1',
        sandboxId: 'sbx-1',
      })

      // 60s budget minus the 15s reserved for the code itself.
      expect(mockProvisionRuntime).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ timeoutMs: expect.any(Number) })
      )
      const runtimeOptions = mockProvisionRuntime.mock.calls.at(-1)?.[2] as
        | { timeoutMs: number }
        | undefined
      expect(runtimeOptions?.timeoutMs).toBeGreaterThan(44_000)
      expect(runtimeOptions?.timeoutMs).toBeLessThanOrEqual(45_000)
    }
  )

  it.each(PROVIDERS)(
    'caps the install at its own ceiling when the budget is generous [%s]',
    async (provider) => {
      useProvider(provider)
      const fixture = CONFORMANCE_PROVIDERS[provider]
      fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
      mockResolveSandbox.mockResolvedValue({
        id: 'sbx-1',
        name: 'etl',
        language: CodeLanguage.Python,
        dependencies: ['pandas'],
        strategy: 'runtime',
      })

      await executeInSandbox({
        code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
        language: CodeLanguage.Python,
        timeoutMs: 900_000,
        workspaceId: 'ws-1',
        sandboxId: 'sbx-1',
      })

      expect(mockProvisionRuntime).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ timeoutMs: 240_000 })
      )
    }
  )

  it.each(PROVIDERS)('uses the env template when nothing is selected [%s]', async (provider) => {
    useProvider(provider)
    const fixture = CONFORMANCE_PROVIDERS[provider]
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    await executeInSandbox({
      code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: SCENARIO_BUDGET_MS,
    })

    fixture.expectCreatedWithImage(fixture.images.function)
    // No selection means no install step, on either strategy. Code itself now
    // deliberately runs through the bounded process stream.
    expect(mockProvisionRuntime).not.toHaveBeenCalled()
    expect(mockExecuteCommand).not.toHaveBeenCalled()
  })

  it.each(PROVIDERS)(
    'uses the Mothership image for trusted code and shell executions [%s]',
    async (provider) => {
      useProvider(provider)
      const fixture = CONFORMANCE_PROVIDERS[provider]
      fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

      await executeInSandbox({
        code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
        language: CodeLanguage.Python,
        timeoutMs: SCENARIO_BUDGET_MS,
        sandboxKind: 'mothership',
      })
      await executeShellInSandbox({
        code: 'echo ready',
        envs: {},
        timeoutMs: SCENARIO_BUDGET_MS,
        sandboxKind: 'mothership',
      })

      fixture.expectCreatedWithImage(fixture.images.mothership, 1)
      fixture.expectCreatedWithImage(fixture.images.mothership, 2)
      expect(mockResolveSandbox).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ kind: 'mothership' })
      )
      expect(mockResolveSandbox).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ kind: 'mothership' })
      )
    }
  )

  it.each(PROVIDERS)(
    'does not let a workspace image displace the Mothership image [%s]',
    async (provider) => {
      useProvider(provider)
      const fixture = CONFORMANCE_PROVIDERS[provider]
      const sandbox = await resolveProvider().create('mothership', {
        imageRef: 'workspace-controlled-image',
      })

      fixture.expectCreatedWithImage(fixture.images.mothership)
      await sandbox.kill()
    }
  )

  it('fails closed when the Mothership E2B template is unset', async () => {
    useProvider('e2b')
    const original = mockEnv.MOTHERSHIP_E2B_TEMPLATE_ID
    mockEnv.MOTHERSHIP_E2B_TEMPLATE_ID = undefined
    try {
      await expect(e2bProvider.create('mothership')).rejects.toThrow(
        /MOTHERSHIP_E2B_TEMPLATE_ID is unset/
      )
      expect(mockE2BCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.MOTHERSHIP_E2B_TEMPLATE_ID = original
    }
  })

  it('fails closed when the Mothership Daytona snapshot is unset', async () => {
    useProvider('daytona')
    const original = mockEnv.DAYTONA_SHELL_SNAPSHOT_ID
    mockEnv.DAYTONA_SHELL_SNAPSHOT_ID = undefined
    try {
      await expect(daytonaProvider.create('mothership')).rejects.toThrow(
        /DAYTONA_SHELL_SNAPSHOT_ID is unset/
      )
      expect(mockDaytonaCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.DAYTONA_SHELL_SNAPSHOT_ID = original
    }
  })

  it('does not fall back from the Function E2B template to the Mothership template', async () => {
    const original = mockEnv.E2B_FUNCTION_TEMPLATE_ID
    mockEnv.E2B_FUNCTION_TEMPLATE_ID = undefined
    try {
      await expect(e2bProvider.create('code')).rejects.toThrow(/E2B_FUNCTION_TEMPLATE_ID is unset/)
      expect(mockE2BCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.E2B_FUNCTION_TEMPLATE_ID = original
    }
  })

  it('selects E2B for doc and Pi sandboxes without a Function template', async () => {
    useProvider('e2b')
    const original = mockEnv.E2B_FUNCTION_TEMPLATE_ID
    mockEnv.E2B_FUNCTION_TEMPLATE_ID = undefined
    try {
      const provider = resolveProvider()
      const doc = await provider.create('doc')
      const pi = await provider.create('pi')

      expect(provider.id).toBe('e2b')
      expect(mockE2BCreate).toHaveBeenNthCalledWith(1, 'mothership-docs', expect.anything())
      expect(mockE2BCreate).toHaveBeenNthCalledWith(2, 'sim-pi', expect.anything())
      await expect(provider.create('code')).rejects.toThrow(/E2B_FUNCTION_TEMPLATE_ID is unset/)
      await doc.kill()
      await pi.kill()
    } finally {
      mockEnv.E2B_FUNCTION_TEMPLATE_ID = original
    }
  })

  it('rejects a mutable Function E2B template alias at runtime', async () => {
    const original = mockEnv.E2B_FUNCTION_TEMPLATE_ID
    mockEnv.E2B_FUNCTION_TEMPLATE_ID = 'sim-function-latest'
    try {
      await expect(e2bProvider.create('code')).rejects.toThrow(
        /must be an immutable E2B build reference/
      )
      expect(mockE2BCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.E2B_FUNCTION_TEMPLATE_ID = original
    }
  })

  it('requires the monotonic Function E2B release generation at runtime', async () => {
    const original = mockEnv.E2B_FUNCTION_TEMPLATE_GENERATION
    mockEnv.E2B_FUNCTION_TEMPLATE_GENERATION = undefined
    try {
      await expect(e2bProvider.create('code')).rejects.toThrow(
        /E2B_FUNCTION_TEMPLATE_GENERATION is unset/
      )
      expect(mockE2BCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.E2B_FUNCTION_TEMPLATE_GENERATION = original
    }
  })

  it('rejects an invalid Function E2B release generation at runtime', async () => {
    const original = mockEnv.E2B_FUNCTION_TEMPLATE_GENERATION
    mockEnv.E2B_FUNCTION_TEMPLATE_GENERATION = 'latest'
    try {
      await expect(e2bProvider.create('shell')).rejects.toThrow(
        /must be a positive safe integer release generation/
      )
      expect(mockE2BCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.E2B_FUNCTION_TEMPLATE_GENERATION = original
    }
  })

  it('does not fall back from the Function Daytona snapshot to the Mothership snapshot', async () => {
    const original = mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID
    mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID = undefined
    try {
      await expect(daytonaProvider.create('shell')).rejects.toThrow(
        /DAYTONA_FUNCTION_SNAPSHOT_ID is unset/
      )
      expect(mockDaytonaCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID = original
    }
  })

  it('selects Daytona for doc and Pi sandboxes without a Function snapshot', async () => {
    useProvider('daytona')
    const original = mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID
    mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID = undefined
    try {
      const provider = resolveProvider()
      const doc = await provider.create('doc')
      const pi = await provider.create('pi')

      expect(provider.id).toBe('daytona')
      expect(mockDaytonaCreate).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ snapshot: 'mothership-docs:v1' })
      )
      expect(mockDaytonaCreate).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ snapshot: 'sim-pi:v1' })
      )
      await expect(provider.create('code')).rejects.toThrow(/DAYTONA_FUNCTION_SNAPSHOT_ID is unset/)
      await doc.kill()
      await pi.kill()
    } finally {
      mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID = original
    }
  })

  it('rejects a mutable Function Daytona snapshot name at runtime', async () => {
    const original = mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID
    mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID = 'sim-function:latest'
    try {
      await expect(daytonaProvider.create('shell')).rejects.toThrow(
        /must be an immutable Daytona snapshot ID/
      )
      expect(mockDaytonaCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.DAYTONA_FUNCTION_SNAPSHOT_ID = original
    }
  })

  it.each(PROVIDERS)(
    'propagates the execution budget to sandbox lifetime and code timeout [%s]',
    async (provider) => {
      useProvider(provider)
      const fixture = CONFORMANCE_PROVIDERS[provider]
      fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

      await executeInSandbox({
        code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
        language: CodeLanguage.Python,
        timeoutMs: 46_000,
      })

      fixture.expectLifetimeBudget(46_000)
      fixture.expectCommandBudget(46_000, 45_000)
    }
  )

  it.each(PROVIDERS)('does not raise a sub-15s caller budget [%s]', async (provider) => {
    useProvider(provider)
    const fixture = CONFORMANCE_PROVIDERS[provider]
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    await executeInSandbox({
      code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: 10_000,
    })

    fixture.expectCommandBudget(10_000, 0)
  })
})

describe('provider selection', () => {
  it('routes by SANDBOX_PROVIDER, defaulting to E2B when unset', async () => {
    e2bFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    daytonaFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    mockEnv.SANDBOX_PROVIDER = undefined
    await executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })
    expect(mockE2BCreate).toHaveBeenCalledTimes(1)
    expect(mockDaytonaCreate).not.toHaveBeenCalled()

    useProvider('daytona')
    await executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })
    expect(mockDaytonaCreate).toHaveBeenCalledTimes(1)
  })

  it('restores E2B PATH after login startup without inlining environment values', async () => {
    useProvider('e2b')
    const sandbox = await e2bProvider.create('shell')
    const path = '/opt/sim-cli/kubectl/bin:/usr/bin:/bin'
    const secret = 'must-stay-out-of-command-source'

    await sandbox.runCommand('kubectl version --client', {
      timeoutMs: 1000,
      envs: {
        PATH: path,
        SECRET_VALUE: secret,
        __SIM_E2B_COMMAND_PATH: 'preserve-user-value',
      },
    })

    const [command, options] = mockE2BCommandsRun.mock.calls.at(-1) ?? []
    expect(command).toContain(
      'export PATH="$__SIM_E2B_COMMAND_PATH_"; unset __SIM_E2B_COMMAND_PATH_'
    )
    expect(command).toContain('kubectl version --client')
    expect(command).not.toContain(path)
    expect(command).not.toContain(secret)
    expect(options.envs).toMatchObject({
      SECRET_VALUE: secret,
      __SIM_E2B_COMMAND_PATH: 'preserve-user-value',
      __SIM_E2B_COMMAND_PATH_: path,
    })
    expect(options.envs).not.toHaveProperty('PATH')

    await sandbox.kill()
  })

  it('throws on an unknown SANDBOX_PROVIDER', async () => {
    mockEnv.SANDBOX_PROVIDER = 'modal'
    await expect(
      executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })
    ).rejects.toThrow(/Unknown SANDBOX_PROVIDER "modal"/)
  })

  it('resolves SANDBOX_PROVIDER case-insensitively', async () => {
    mockEnv.SANDBOX_PROVIDER = 'Daytona'
    daytonaFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    await executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })

    expect(mockDaytonaCreate).toHaveBeenCalledTimes(1)
    expect(mockE2BCreate).not.toHaveBeenCalled()
  })

  it('binds language at create time so JS never runs through the Python toolbox', async () => {
    useProvider('daytona')
    daytonaFixture.stubShellCommand(`${SIM_RESULT_PREFIX}null`, '', 0)

    await executeInSandbox({ code: 'x', language: CodeLanguage.JavaScript, timeoutMs: 1000 })

    expect(mockDaytonaCreate).toHaveBeenCalledWith(
      expect.objectContaining({ language: 'javascript' })
    )
    expect(mockExecuteSessionCommand).toHaveBeenCalledTimes(1)
    expect(mockProcessCodeRun).not.toHaveBeenCalled()
    expect(mockInterpreterRunCode).not.toHaveBeenCalled()
    expect(mockCreateFolder).not.toHaveBeenCalled()
    expect(mockDeleteFile).toHaveBeenCalledWith(expect.stringMatching(/^\.sim-function-/), false)
  })

  it.each(PROVIDERS)('runs the trusted JavaScript preload on %s', async (provider) => {
    useProvider(provider)
    const fixture = CONFORMANCE_PROVIDERS[provider]
    fixture.stubShellCommand(`${SIM_RESULT_PREFIX}null`, '', 0)

    await executeInSandbox({
      code: `console.log(${JSON.stringify(`${SIM_RESULT_PREFIX}null`)})`,
      language: CodeLanguage.JavaScript,
      timeoutMs: SCENARIO_BUDGET_MS,
      runtimeBindings: [{ name: '__opaque_intrinsic', kind: 'javascript-runtime' }],
    })

    const preloadContent = fixture.writes().find(({ path }) => path.endsWith('.cjs'))?.content
    expect(sandboxWriteBuffer(preloadContent).toString('utf8')).toContain(
      'objectConstructor.defineProperty(globalThis, "__opaque_intrinsic"'
    )

    fixture.expectJavaScriptPreloadLaunch()
  })

  it('hard-stops Daytona JavaScript output through the streamed module runner', async () => {
    useProvider('daytona')
    const oversized = 'x'.repeat(MAX_SANDBOX_PROCESS_OUTPUT_BYTES + 1)
    mockGetSessionCommandLogs.mockImplementationOnce(async (_sessionId, _commandId, onStdout) => {
      emitDaytonaStreamReady(onStdout)
      onStdout(oversized)
    })

    await expect(
      executeInSandbox({
        code: 'console.log("x")',
        language: CodeLanguage.JavaScript,
        timeoutMs: 1000,
      })
    ).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      outputKind: 'process',
    })
    expect(mockProcessCodeRun).not.toHaveBeenCalled()
    expect(mockDeleteFile).toHaveBeenCalledTimes(3)
    expect(mockDelete).toHaveBeenCalledTimes(1)
  })

  it('applies the default process-output cap before Daytona buffers command output', async () => {
    useProvider('daytona')
    const oversized = 'x'.repeat(MAX_SANDBOX_PROCESS_OUTPUT_BYTES + 1)
    mockGetSessionCommandLogs.mockImplementationOnce(async (_sessionId, _commandId, onStdout) => {
      emitDaytonaStreamReady(onStdout)
      onStdout(oversized)
    })
    const sandbox = await daytonaProvider.create('shell')

    await expect(sandbox.runCommand('emit-output', { timeoutMs: 1000 })).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      outputKind: 'process',
      limitBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
    })
    expect(mockExecuteCommand).not.toHaveBeenCalled()
    expect(mockDelete).toHaveBeenCalledTimes(1)
  })

  it('rejects unsafe Daytona environment names before creating a process session', async () => {
    useProvider('daytona')
    const sandbox = await daytonaProvider.create('shell')

    await expect(
      sandbox.runCommand('true', {
        envs: { 'SAFE\n$(touch /tmp/injected)': 'value' },
        timeoutMs: 1000,
      })
    ).rejects.toThrow(/environment variable names/)
    expect(mockCreateSession).not.toHaveBeenCalled()
    expect(mockUploadFile).not.toHaveBeenCalled()
    await sandbox.kill()
  })

  it('fails closed when a Daytona snapshot id is unset', async () => {
    useProvider('daytona')
    const original = mockEnv.DAYTONA_DOC_SNAPSHOT_ID
    mockEnv.DAYTONA_DOC_SNAPSHOT_ID = undefined

    await expect(
      executeInSandbox({
        code: 'x',
        language: CodeLanguage.Python,
        timeoutMs: 1000,
        sandboxKind: 'doc',
      })
    ).rejects.toThrow(/DAYTONA_DOC_SNAPSHOT_ID is unset/)
    mockEnv.DAYTONA_DOC_SNAPSHOT_ID = original
  })

  it('accumulates streamed Pi output into stdout/stderr, not just callbacks', async () => {
    useProvider('daytona')
    // Daytona streams via getSessionCommandLogs callbacks; the runner must also
    // return the joined output so the Pi cloud flow can parse markers from stdout
    // and format errors from stderr.
    mockGetSessionCommandLogs.mockImplementation(
      async (
        _sid: string,
        _cid: string,
        onStdout: (c: string) => void,
        onStderr: (c: string) => void
      ) => {
        onStdout('__BASE_SHA__=abc123\n')
        onStderr('warning: detached HEAD\n')
      }
    )
    mockGetSessionCommand.mockResolvedValue({ exitCode: 2 })

    const streamedOut: string[] = []
    const result = await withPiSandbox({}, (runner) =>
      runner.run('git clone ...', {
        timeoutMs: 1000,
        onStdout: (c) => streamedOut.push(c),
      })
    )

    expect(result.stdout).toContain('__BASE_SHA__=abc123')
    expect(result.stderr).toContain('detached HEAD')
    expect(result.exitCode).toBe(2)
    // Callbacks still fire for live streaming.
    expect(streamedOut.join('')).toContain('__BASE_SHA__=abc123')
  })

  it('enforces the timeout on a hung streaming command', async () => {
    useProvider('daytona')
    // runAsync returns immediately, so a never-resolving log stream must be
    // bounded by the timeout rather than awaited forever.
    mockGetSessionCommandLogs.mockReturnValue(new Promise<void>(() => {}))

    const result = await withPiSandbox({}, (runner) =>
      runner.run('hang forever', { timeoutMs: 20, onStdout: () => {} })
    )

    expect(result.exitCode).toBe(124)
    expect(result.stderr).toContain('timed out')
    // The session is deleted to terminate the still-running command.
    expect(mockDeleteSession).toHaveBeenCalled()
  })

  it('surfaces the thrown error when the stream rejects', async () => {
    useProvider('daytona')
    // A failure with no chunks streamed must still carry the error detail, not an
    // empty/opaque message.
    mockGetSessionCommandLogs.mockRejectedValue(new Error('session died'))

    const result = await withPiSandbox({}, (runner) =>
      runner.run('git clone ...', { timeoutMs: 1000, onStdout: () => {} })
    )

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('session died')
  })

  it('surfaces the error when starting the streamed command throws', async () => {
    useProvider('daytona')
    mockExecuteSessionCommand.mockRejectedValue(new Error('start failed'))

    const result = await withPiSandbox({}, (runner) =>
      runner.run('git clone ...', { timeoutMs: 1000, onStdout: () => {} })
    )

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('start failed')
  })
})

describe('Pi sandbox lifetime', () => {
  afterEach(() => {
    mockEnv.PI_SANDBOX_LIFETIME_MS = undefined
  })

  it('asks E2B for a lifetime that outlasts the longest execution', async () => {
    useProvider('e2b')

    await withPiSandbox({}, async () => undefined)

    const [template, options] = mockE2BCreate.mock.calls[0]
    expect(template).toBe('sim-pi')
    // E2B's default is five minutes, which kills any Pi run that outlives it.
    expect(options.timeoutMs).toBe(resolvePiSandboxLifetimeMs())
    // The execution ceiling may exceed one continuous E2B session; the provider
    // hard limit remains authoritative for this sandbox.
    expect(options.timeoutMs).toBeLessThanOrEqual(getMaxExecutionTimeout())
    expect(options.timeoutMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000)
  })

  it('clamps a configured lifetime that would exceed the ceiling', async () => {
    useProvider('e2b')
    mockEnv.PI_SANDBOX_LIFETIME_MS = '90000000'

    await withPiSandbox({}, async () => undefined)

    expect(mockE2BCreate.mock.calls[0][1].timeoutMs).toBe(resolvePiSandboxLifetimeMs())
  })

  it('honours a configured lifetime between the floor and the ceiling', async () => {
    useProvider('e2b')
    mockEnv.PI_SANDBOX_LIFETIME_MS = '2700000'

    await withPiSandbox({}, async () => undefined)

    expect(mockE2BCreate.mock.calls[0][1].timeoutMs).toBe(2_700_000)
  })

  it('raises a configured lifetime too short to clone, run, and push in', async () => {
    useProvider('e2b')
    // Ten minutes is the clone reserve on its own, so the turn and the push would
    // race a sandbox E2B may already have reaped.
    mockEnv.PI_SANDBOX_LIFETIME_MS = '600000'

    await withPiSandbox({}, async () => undefined)

    expect(mockE2BCreate.mock.calls[0][1].timeoutMs).toBe(PI_SANDBOX_MIN_LIFETIME_MS)
  })

  it('propagates short-lived execution budgets to E2B', async () => {
    useProvider('e2b')
    e2bFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    await executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })

    const timeoutMs = mockE2BCreate.mock.calls[0][1].timeoutMs
    expect(timeoutMs).toBeGreaterThan(0)
    expect(timeoutMs).toBeLessThanOrEqual(1000)
  })

  it('caps a long workflow call to E2B continuous lifetime without rejecting it', async () => {
    useProvider('e2b')
    e2bFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    await executeInSandbox({
      code: 'x',
      language: CodeLanguage.Python,
      timeoutMs: 7 * 24 * 60 * 60 * 1000,
    })

    expect(mockE2BCreate.mock.calls[0][1].timeoutMs).toBe(E2B_MAX_SANDBOX_LIFETIME_MS)
    expect(mockE2BCommandsRun.mock.calls.at(-1)?.[1].timeoutMs).toBe(E2B_MAX_SANDBOX_LIFETIME_MS)
  })

  it('caps long shell commands to E2B continuous lifetime', async () => {
    useProvider('e2b')

    await executeShellInSandbox({
      code: 'sleep 1',
      timeoutMs: 7 * 24 * 60 * 60 * 1000,
    })

    expect(mockE2BCreate.mock.calls[0][1].timeoutMs).toBe(E2B_MAX_SANDBOX_LIFETIME_MS)
    expect(mockE2BCommandsRun.mock.calls[0][1].timeoutMs).toBe(E2B_MAX_SANDBOX_LIFETIME_MS)
  })

  it('does not call an early timeout the 24-hour provider limit', async () => {
    useProvider('e2b')
    mockE2BCommandsRun.mockRejectedValueOnce(e2bFixture.timeoutError())

    await expect(
      executeInSandbox({
        code: 'x',
        language: CodeLanguage.Python,
        timeoutMs: 7 * 24 * 60 * 60 * 1000,
      })
    ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
    expect(mockRecordSandboxProviderLimit).not.toHaveBeenCalled()
  })

  it('does not call cancellation near 24 hours a provider-limit event', async () => {
    useProvider('e2b')
    const controller = new AbortController()
    const timeoutError = e2bFixture.timeoutError()
    mockE2BCommandsRun.mockImplementationOnce(async () => {
      controller.abort(new DOMException('user', 'AbortError'))
      throw timeoutError
    })
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValue(E2B_MAX_SANDBOX_LIFETIME_MS)

    try {
      await expect(
        executeInSandbox({
          code: 'x',
          language: CodeLanguage.Python,
          timeoutMs: 7 * 24 * 60 * 60 * 1000,
          signal: controller.signal,
        })
      ).rejects.toMatchObject({ name: 'AbortError', message: 'user' })
      expect(mockRecordSandboxProviderLimit).not.toHaveBeenCalled()
    } finally {
      now.mockRestore()
    }
  })

  it('explains the provider limit when a capped E2B execution reaches 24 hours', async () => {
    useProvider('e2b')
    const timeoutError = new Error('Execution timed out — the timeoutMs option was reached')
    timeoutError.name = 'TimeoutError'
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    mockE2BCommandsRun.mockImplementationOnce(async () => {
      now.mockReturnValue(E2B_MAX_SANDBOX_LIFETIME_MS)
      throw timeoutError
    })

    try {
      const result = await executeInSandbox({
        code: 'x',
        language: CodeLanguage.Python,
        timeoutMs: 7 * 24 * 60 * 60 * 1000,
        meterUsage: true,
      })

      expect(result.error).toContain('E2B reached its 24-hour limit')
      expect(result.error).toContain('workflow timeout may be longer')
      expect(result.cost).toBeUndefined()
      expect(mockRecordSandboxProviderLimit).toHaveBeenCalledWith({
        provider: 'e2b',
        operation: 'code',
      })
    } finally {
      now.mockRestore()
    }
  })

  it('records the provider limit when a capped E2B shell command reaches 24 hours', async () => {
    useProvider('e2b')
    const timeoutError = new Error("Deadline exceeded: likely due to exceeding 'timeoutMs'")
    timeoutError.name = 'TimeoutError'
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    mockE2BCommandsRun.mockImplementationOnce(async () => {
      now.mockReturnValue(E2B_MAX_SANDBOX_LIFETIME_MS)
      throw timeoutError
    })

    try {
      const result = await executeShellInSandbox({
        code: 'sleep infinity',
        timeoutMs: 7 * 24 * 60 * 60 * 1000,
        meterUsage: true,
      })

      expect(result.error).toContain('E2B reached its 24-hour limit')
      expect(result.cost).toBeUndefined()
      expect(mockRecordSandboxProviderLimit).toHaveBeenCalledWith({
        provider: 'e2b',
        operation: 'command',
      })
    } finally {
      now.mockRestore()
    }
  })

  it("honours a caller's lifetime below the ceiling", async () => {
    useProvider('e2b')

    // This is the run's own execution deadline arriving from the backend. It is
    // deliberately not subject to PI_SANDBOX_MIN_LIFETIME_MS: that floor guards a
    // misconfigured env var, whereas a short deadline is a fact about the run,
    // and rounding it up is what left a five-minute run's sandbox billing for an
    // hour.
    await withPiSandbox({ lifetimeMs: 4 * 60 * 1000 }, async () => undefined)

    expect(mockE2BCreate.mock.calls[0][1].timeoutMs).toBe(4 * 60 * 1000)
  })

  it('does not read an expired lifetime as no lifetime at all', async () => {
    useProvider('e2b')

    // Zero is what a run past its deadline resolves to. Testing it for
    // truthiness would drop the key and hand that run E2B's five-minute default
    // — longer than the ceiling it asked for, on the run least entitled to it.
    await withPiSandbox({ lifetimeMs: 0 }, async () => undefined)

    expect(mockE2BCreate.mock.calls[0][1]).toHaveProperty('timeoutMs', 0)
  })

  it('creates Daytona sandboxes as ephemeral with a wall-clock TTL', async () => {
    useProvider('daytona')

    await withPiSandbox({}, async () => undefined)

    expect(mockDaytonaCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshot: 'sim-pi:v1',
        ephemeral: true,
        ttlMinutes: Math.ceil(resolvePiSandboxLifetimeMs() / 60_000),
      })
    )
  })
})
