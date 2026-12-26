/**
 * The provider conformance scenarios (`conformance.test-helpers.ts`) on E2B, Daytona, and boxd,
 * against their mocked SDKs, plus the behavior only those SDKs have. The Kubernetes leg runs a real
 * agent per pod, so it lives in the integration tier: `conformance.integration.ts`.
 */
import { Readable } from 'node:stream'
import { envMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { CodeLanguage } from '@/lib/execution/languages'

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
  mockBoxdClient,
  mockBoxdCreate,
  mockBoxdWaitUntilReady,
  mockBoxdStreamExec,
  mockBoxdDelete,
  mockBoxdFsStat,
  mockBoxdFsReadStream,
  mockBoxdFsWrite,
  mockBoxdFsRemove,
  mockBoxdFsList,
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
  mockBoxdClient: vi.fn(),
  mockBoxdCreate: vi.fn(),
  mockBoxdWaitUntilReady: vi.fn(),
  mockBoxdStreamExec: vi.fn(),
  mockBoxdDelete: vi.fn(),
  mockBoxdFsStat: vi.fn(),
  mockBoxdFsReadStream: vi.fn(),
  mockBoxdFsWrite: vi.fn(),
  mockBoxdFsRemove: vi.fn(),
  mockBoxdFsList: vi.fn(),
}))

vi.mock('@e2b/code-interpreter', () => ({ Sandbox: { create: mockE2BCreate } }))
vi.mock('@daytona/sdk', () => ({
  Daytona: class {
    create = mockDaytonaCreate
  },
}))
vi.mock('@boxd-sh/sdk', () => ({
  Boxd: class {
    constructor(options: unknown) {
      mockBoxdClient(options)
    }
    machines = {
      create: mockBoxdCreate,
      waitUntilReady: mockBoxdWaitUntilReady,
      streamExec: mockBoxdStreamExec,
      delete: mockBoxdDelete,
      fs: {
        stat: mockBoxdFsStat,
        readStream: mockBoxdFsReadStream,
        write: mockBoxdFsWrite,
        remove: mockBoxdFsRemove,
        list: mockBoxdFsList,
      },
    }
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

import { getMaxExecutionTimeout } from '@/lib/core/execution-limits'
import {
  executeInSandbox,
  executeShellInSandbox,
  SIM_RESULT_PREFIX,
  withPiSandbox,
} from '@/lib/execution/remote-sandbox'
import { boxdProvider, resolveBoxdSandboxLifetimeMs } from '@/lib/execution/remote-sandbox/boxd'
import {
  type ConformanceLegs,
  type ConformanceMocks,
  type ConformanceProviderFixture,
  conformanceScenarios,
  createDispatchScenario,
  customDependencyScenarios,
  javaScriptPreloadScenario,
  removeSandboxDirectories,
  resetSandboxDirectories,
  sandboxWriteBuffer,
  useProvider,
} from '@/lib/execution/remote-sandbox/conformance.test-helpers'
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
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES,
} from '@/lib/execution/remote-sandbox/output-limits'
import { resolvePiSandboxLifetimeMs } from '@/lib/execution/remote-sandbox/pi-lifetime'
import { resolveProvider } from '@/lib/execution/remote-sandbox/provider'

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

function emitDaytonaStreamReady(onStdout: (chunk: string) => void): void {
  const command = mockExecuteSessionCommand.mock.calls.at(-1)?.[1]?.command
  if (typeof command === 'string' && command.includes('__SIM_DAYTONA_STREAM_READY__')) {
    onStdout('__SIM_DAYTONA_STREAM_READY__\n')
  }
}

interface FakeBoxdExec {
  stdout?: string
  stderr?: string
  exitCode?: number
  /** Rejects the exit wait, as a dropped exec stream does. */
  error?: unknown
  /** Runs once the exec starts, before any output arrives. */
  onStart?: () => void | Promise<void>
  /** Never ends on its own; only `close()` releases it. */
  hang?: boolean
}

/** An exec stream in the shape `machines.streamExec` returns. */
function fakeBoxdStream(spec: FakeBoxdExec = {}) {
  let release!: () => void
  const closed = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = Promise.resolve().then(() => spec.onStart?.())
  async function* output(text: string | undefined): AsyncGenerator<Uint8Array> {
    await started
    if (spec.hang) {
      await closed
      return
    }
    if (text) yield Buffer.from(text)
  }
  return {
    stdout: output(spec.stdout),
    stderr: output(spec.stderr),
    wait: async () => {
      await started
      if (spec.hang) {
        await closed
        throw new Error('exec stream closed')
      }
      if (spec.error) throw spec.error
      return spec.exitCode ?? 0
    },
    close: vi.fn(() => release()),
  }
}

function stubBoxdExec(spec: FakeBoxdExec, once = true) {
  const implementation = () => fakeBoxdStream(spec)
  if (once) mockBoxdStreamExec.mockImplementationOnce(implementation)
  else mockBoxdStreamExec.mockImplementation(implementation)
}

const BOXD_ENV_PRELUDE = /^set -a; \. (\/tmp\/\.sim-env-[A-Za-z0-9_-]+); set \+a; rm -f \1; /

/**
 * The script and environment of one boxd exec call. The adapter delivers the
 * environment as a file the script sources, so it is read back from that write.
 */
function boxdExecCall(index: number): { script: string; env: Record<string, string> } {
  const request = mockBoxdStreamExec.mock.calls.at(index)?.[1] as { command: string[] } | undefined
  const source = request?.command.at(-1) ?? ''
  const envPath = BOXD_ENV_PRELUDE.exec(source)?.[1]
  const envWrite = mockBoxdFsWrite.mock.calls.find((call) => call[1] === envPath)
  const env: Record<string, string> = {}
  if (envWrite) {
    const envFile = Buffer.from(envWrite[2]).toString()
    for (const [, name, value] of envFile.matchAll(
      /^([A-Za-z_][A-Za-z0-9_]*)='((?:[^']|'\\'')*)'$/gm
    )) {
      env[name] = value.replaceAll("'\\''", "'")
    }
  }
  return { script: source.replace(BOXD_ENV_PRELUDE, ''), env }
}

function boxdStat(size: number, type: 'file' | 'directory' | 'symlink' | 'fifo' = 'file') {
  return {
    size,
    type,
    targetType: type,
    isFile: type === 'file',
    isDir: type === 'directory',
    isSymlink: type === 'symlink',
  }
}

const boxdFixture: MockedSdkFixture = {
  images: {
    function: 'sim-function',
    mothership: 'mothership-shell',
    doc: 'mothership-docs',
  },
  mergesStderrIntoStdout: false,
  billsUsage: true,
  scriptsSdk: true,
  ...sdkHooks({
    create: mockBoxdCreate,
    kill: mockBoxdDelete,
    write: mockBoxdFsWrite,
    read: mockBoxdFsReadStream,
    inspect: mockBoxdFsStat,
    list: mockBoxdFsList,
    remove: mockBoxdFsRemove,
    launch: mockBoxdStreamExec,
    process: mockBoxdStreamExec,
    timeoutError: () => boxdFixture.timeoutError(),
    lateSandbox: () => boxdFixture.lateSandbox(),
  }),
  // boxd has no exec deadline of its own; the adapter's timer ends a hung stream.
  stubTimeoutOnce() {
    stubBoxdExec({ hang: true })
  },
  failNextProcess(error, before) {
    stubBoxdExec({
      onStart: () => {
        before?.()
        throw error
      },
    })
  },
  failProcesses(error) {
    stubBoxdExec({ error }, false)
  },
  failNextRead(error) {
    mockBoxdFsReadStream.mockImplementationOnce(() => {
      throw error
    })
  },
  removedPaths: () => mockBoxdFsRemove.mock.calls.map(([, path]) => String(path)),
  timeoutError() {
    return new Error('exec stream closed')
  },
  stubCodeRun(stdout) {
    stubBoxdExec({ stdout }, false)
  },
  stubShellCommand(stdout, stderr, exitCode) {
    stubBoxdExec({ stdout, stderr, exitCode })
  },
  stubStreamedStdoutOnce(chunk) {
    stubBoxdExec({ stdout: chunk })
  },
  stubPiStdoutOnce(chunk) {
    stubBoxdExec({ stdout: chunk })
  },
  stubPiStderrOnce(chunk) {
    stubBoxdExec({ stderr: chunk })
  },
  stubTimedOutProcessAfterOnce(effect) {
    stubBoxdExec({ onStart: effect, exitCode: 124 })
  },
  stubMountFetchFailure() {
    stubBoxdExec({ stderr: 'curl: (22) 404', exitCode: 22 }, false)
  },
  stubOutputFileSizes(...sizes) {
    for (const size of sizes) {
      mockBoxdFsStat.mockResolvedValueOnce(boxdStat(size))
    }
  },
  stubNonRegularOutputFile() {
    mockBoxdFsStat.mockResolvedValueOnce(boxdStat(1, 'fifo'))
  },
  stubOutputFileRead(content, onRead) {
    mockBoxdFsReadStream.mockImplementationOnce(async function* () {
      onRead?.()
      yield typeof content === 'string' ? Buffer.from(content) : content
    })
  },
  stubOutputDirListing(entries) {
    mockBoxdFsList.mockResolvedValueOnce(
      entries.map((entry) => ({
        name: entry.path.split('/').pop(),
        path: entry.path,
        ...boxdStat(entry.size, entry.kind === 'dir' ? 'directory' : 'file'),
      }))
    )
  },
  lateSandbox() {
    return {
      id: 'late-sandbox',
      source: { kind: 'snapshot', name: 'sim-function', id: 'snap_1', version: 3 },
    }
  },
  writes() {
    return mockBoxdFsWrite.mock.calls.map((call, index) => ({
      path: String(call[1]),
      content: call[2],
      order: mockBoxdFsWrite.mock.invocationCallOrder[index],
    }))
  },
  launchedCommands() {
    return mockBoxdStreamExec.mock.calls.map((_call, index) => boxdExecCall(index).script)
  },
  expectCommandEnvironment(expected, secret) {
    const { env } = boxdExecCall(0)
    expect(env).toMatchObject(expected)
    if (secret !== undefined) expect(JSON.stringify(env)).not.toContain(secret)
    const request = mockBoxdStreamExec.mock.calls[0]?.[1] as { command: string[] } | undefined
    if (!request) throw new Error('boxd exec was not called')
    const source = request.command.at(-1)
    const envPath = BOXD_ENV_PRELUDE.exec(source ?? '')?.[1]
    const envWriteIndex = mockBoxdFsWrite.mock.calls.findIndex((call) => call[1] === envPath)
    return {
      deliveredAt: mockBoxdFsWrite.mock.invocationCallOrder[envWriteIndex] ?? 0,
      launchedAt: mockBoxdStreamExec.mock.invocationCallOrder[0],
    }
  },
  expectCommandEnvironmentLacks(name) {
    expect(boxdExecCall(0).env[name]).toBe(undefined)
  },
  expectCreatedWithImage(image, nth) {
    const created = expect.objectContaining({ fromSnapshot: image, isolated: true })
    if (nth === undefined) {
      expect(mockBoxdCreate).toHaveBeenCalledWith(created)
    } else {
      expect(mockBoxdCreate).toHaveBeenNthCalledWith(nth, created)
    }
  },
  expectLifetimeBudget(budgetMs) {
    const { deleteAfter } = mockBoxdCreate.mock.calls[0][0]
    expect(deleteAfter).toBeGreaterThan(budgetMs / 1000 - 1)
    expect(deleteAfter).toBeLessThanOrEqual(budgetMs / 1000)
  },
  // boxd bounds a command by the machine's wall-clock lifetime and the adapter's own timer.
  expectCommandBudget(budgetMs, exclusiveFloorMs) {
    const { deleteAfter } = mockBoxdCreate.mock.calls[0][0]
    expect(deleteAfter * 1000).toBeGreaterThan(exclusiveFloorMs)
    expect(deleteAfter).toBeLessThanOrEqual(Math.ceil(budgetMs / 1000))
  },
  expectJavaScriptPreloadLaunch() {
    const writtenFunctionPaths = mockBoxdFsWrite.mock.calls
      .map(([, path]) => String(path))
      .filter((path) => path.includes('.sim-function-'))
    expect(writtenFunctionPaths).toEqual([
      expect.stringMatching(/^\.sim-function-[A-Za-z0-9_-]+\.mjs$/),
      expect.stringMatching(/^\.sim-function-[A-Za-z0-9_-]+\.cjs$/),
      expect.stringMatching(/^\.sim-function-[A-Za-z0-9_-]+\.sh$/),
    ])
    const { env } = boxdExecCall(-1)
    expect(env.SIM_CODE_PATH).toMatch(/^\.sim-function-[A-Za-z0-9_-]+\.mjs$/)
    expect(env.SIM_PRELOAD_PATH).toMatch(/^\.\/\.sim-function-[A-Za-z0-9_-]+\.cjs$/)
    const launcher = mockBoxdFsWrite.mock.calls.find(([, path]) =>
      String(path).endsWith('.sh')
    )?.[2]
    expect(sandboxWriteBuffer(launcher).toString('utf8')).toContain(
      'ln -s "$SIM_NODE_MODULES_PATH" node_modules'
    )
    // The scratch files go once the run ends.
    expect(mockBoxdFsRemove.mock.calls.map(([, path]) => String(path)).sort()).toEqual(
      [...writtenFunctionPaths].sort()
    )
  },
}

const SDK_LEGS: ConformanceLegs = [
  ['e2b', e2bFixture],
  ['daytona', daytonaFixture],
  ['boxd', boxdFixture],
]

const conformanceMocks: ConformanceMocks = {
  resolveSandbox: mockResolveSandbox,
  provisionRuntime: mockProvisionRuntime,
  recordSandboxTeardownFailure: mockRecordSandboxTeardownFailure,
  executeCommand: mockExecuteCommand,
}

describe('provider-effective sandbox lifetimes', () => {
  it('matches E2B second, Daytona minute, and boxd second rounding', () => {
    expect(resolveE2BSandboxLifetimeMs(1001)).toBe(2000)
    expect(resolveDaytonaSandboxLifetimeMs(1001)).toBe(60_000)
    expect(resolveBoxdSandboxLifetimeMs(1001)).toBe(2000)
  })

  createDispatchScenario(SDK_LEGS)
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
  BOXD_API_KEY: 'test-key',
  BOXD_FUNCTION_SNAPSHOT: 'sim-function@3',
  BOXD_SHELL_SNAPSHOT: 'mothership-shell',
  BOXD_DOC_SNAPSHOT: 'mothership-docs',
  BOXD_PI_SNAPSHOT: 'sim-pi',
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

  mockBoxdCreate.mockImplementation(async (params: { fromSnapshot: string }) => ({
    id: 'sb_1',
    source: { kind: 'snapshot', name: params.fromSnapshot, id: 'snap_1', version: 3 },
  }))
  mockBoxdWaitUntilReady.mockResolvedValue(undefined)
  mockBoxdStreamExec.mockImplementation(() => fakeBoxdStream())
  mockBoxdDelete.mockResolvedValue(undefined)
  mockBoxdFsWrite.mockResolvedValue(undefined)
  mockBoxdFsRemove.mockResolvedValue(undefined)
  mockBoxdFsList.mockResolvedValue([])

  resetSandboxDirectories()
})

afterAll(removeSandboxDirectories)

describe.each(SDK_LEGS)('sandbox conformance [%s]', (provider, fixture) =>
  conformanceScenarios(provider, fixture, conformanceMocks)
)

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
  customDependencyScenarios(SDK_LEGS, conformanceMocks)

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
})

describe('provider selection', () => {
  javaScriptPreloadScenario(SDK_LEGS)

  it('routes by SANDBOX_PROVIDER, defaulting to E2B when unset', async () => {
    e2bFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    daytonaFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)
    boxdFixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    mockEnv.SANDBOX_PROVIDER = undefined
    await executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })
    expect(mockE2BCreate).toHaveBeenCalledTimes(1)
    expect(mockDaytonaCreate).not.toHaveBeenCalled()

    useProvider('daytona')
    await executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })
    expect(mockDaytonaCreate).toHaveBeenCalledTimes(1)

    useProvider('boxd')
    await executeInSandbox({ code: 'x', language: CodeLanguage.Python, timeoutMs: 1000 })
    expect(mockBoxdCreate).toHaveBeenCalledTimes(1)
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

describe('boxd adapter', () => {
  beforeEach(() => useProvider('boxd'))

  it('creates an isolated machine from the pinned snapshot with a wall-clock lifetime', async () => {
    await withPiSandbox({}, async () => undefined)

    expect(mockBoxdCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        fromSnapshot: 'sim-pi',
        isolated: true,
        deleteAfter: Math.ceil(resolvePiSandboxLifetimeMs() / 1000),
        config: { autoSuspendTimeout: 0 },
        labels: { 'sim-sandbox-kind': 'pi' },
      })
    )
    expect(mockBoxdCreate.mock.calls[0][0].name).toMatch(/^sim-sandbox-[a-z0-9]{10}$/)
    expect(mockBoxdWaitUntilReady).toHaveBeenCalledWith('sb_1', expect.anything())
    expect(mockBoxdDelete).toHaveBeenCalledWith('sb_1')
  })

  it('strips the version pin from the snapshot it restores', async () => {
    const sandbox = await boxdProvider.create('code')

    expect(mockBoxdCreate).toHaveBeenCalledWith(
      expect.objectContaining({ fromSnapshot: 'sim-function' })
    )
    await sandbox.kill()
  })

  it('fails closed and deletes the machine when the snapshot moved past the pinned version', async () => {
    mockBoxdCreate.mockResolvedValueOnce({
      id: 'sb_moved',
      source: { kind: 'snapshot', name: 'sim-function', id: 'snap_1', version: 4 },
    })

    await expect(boxdProvider.create('code')).rejects.toThrow(
      /sim-function is at version 4, but this deployment is pinned to version 3/
    )
    expect(mockBoxdWaitUntilReady).not.toHaveBeenCalled()
    expect(mockBoxdDelete).toHaveBeenCalledWith('sb_moved')
  })

  it('deletes a machine that never becomes ready', async () => {
    mockBoxdWaitUntilReady.mockRejectedValueOnce(new Error('not ready in time'))

    await expect(boxdProvider.create('shell')).rejects.toThrow('not ready in time')
    expect(mockBoxdDelete).toHaveBeenCalledWith('sb_1')
  })

  it('requires BOXD_API_KEY', async () => {
    const original = mockEnv.BOXD_API_KEY
    mockEnv.BOXD_API_KEY = undefined
    try {
      await expect(boxdProvider.create('code')).rejects.toThrow(/BOXD_API_KEY is required/)
      expect(mockBoxdCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.BOXD_API_KEY = original
    }
  })

  it('shares one client across sandboxes and replaces it when the key or region changes', async () => {
    const original = { apiKey: mockEnv.BOXD_API_KEY, region: mockEnv.BOXD_REGION }
    try {
      mockEnv.BOXD_API_KEY = 'boxd-key-a'
      mockEnv.BOXD_REGION = undefined
      const first = await boxdProvider.create('code')
      const second = await boxdProvider.create('shell')
      expect(mockBoxdClient.mock.calls).toEqual([[{ apiKey: 'boxd-key-a' }]])

      mockEnv.BOXD_REGION = 'nyc'
      const third = await boxdProvider.create('code')
      expect(mockBoxdClient).toHaveBeenLastCalledWith({ apiKey: 'boxd-key-a', region: 'nyc' })
      expect(mockBoxdClient).toHaveBeenCalledTimes(2)
      await Promise.all([first.kill(), second.kill(), third.kill()])
    } finally {
      mockEnv.BOXD_API_KEY = original.apiKey
      mockEnv.BOXD_REGION = original.region
    }
  })

  it('fails closed when the Mothership boxd snapshot is unset', async () => {
    const original = mockEnv.BOXD_SHELL_SNAPSHOT
    mockEnv.BOXD_SHELL_SNAPSHOT = undefined
    try {
      await expect(boxdProvider.create('mothership')).rejects.toThrow(
        /BOXD_SHELL_SNAPSHOT is unset/
      )
      expect(mockBoxdCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.BOXD_SHELL_SNAPSHOT = original
    }
  })

  it('does not fall back from the Function boxd snapshot to the Mothership snapshot', async () => {
    const original = mockEnv.BOXD_FUNCTION_SNAPSHOT
    mockEnv.BOXD_FUNCTION_SNAPSHOT = undefined
    try {
      await expect(boxdProvider.create('shell')).rejects.toThrow(/BOXD_FUNCTION_SNAPSHOT is unset/)
      expect(mockBoxdCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.BOXD_FUNCTION_SNAPSHOT = original
    }
  })

  it('selects boxd for doc and Pi sandboxes without a Function snapshot', async () => {
    const original = mockEnv.BOXD_FUNCTION_SNAPSHOT
    mockEnv.BOXD_FUNCTION_SNAPSHOT = undefined
    try {
      const provider = resolveProvider()
      const doc = await provider.create('doc')
      const pi = await provider.create('pi')

      expect(provider.id).toBe('boxd')
      expect(mockBoxdCreate).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ fromSnapshot: 'mothership-docs' })
      )
      expect(mockBoxdCreate).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ fromSnapshot: 'sim-pi' })
      )
      await expect(provider.create('code')).rejects.toThrow(/BOXD_FUNCTION_SNAPSHOT is unset/)
      await doc.kill()
      await pi.kill()
    } finally {
      mockEnv.BOXD_FUNCTION_SNAPSHOT = original
    }
  })

  it('rejects an unpinned Function boxd snapshot at runtime', async () => {
    const original = mockEnv.BOXD_FUNCTION_SNAPSHOT
    mockEnv.BOXD_FUNCTION_SNAPSHOT = 'sim-function'
    try {
      await expect(boxdProvider.create('shell')).rejects.toThrow(/must pin a boxd snapshot version/)
      expect(mockBoxdCreate).not.toHaveBeenCalled()
    } finally {
      mockEnv.BOXD_FUNCTION_SNAPSHOT = original
    }
  })

  it('delivers environment values in an owner-only file, never in the command line', async () => {
    const sandbox = await boxdProvider.create('shell')

    await sandbox.runCommand('echo "$SECRET_VALUE"', {
      timeoutMs: 1000,
      envs: { SECRET_VALUE: "it's-out-of-the-command-line" },
    })

    const [, request] = mockBoxdStreamExec.mock.calls[0]
    expect(request).toEqual({
      command: ['bash', '-c', expect.stringMatching(BOXD_ENV_PRELUDE)],
      closeStdin: true,
    })
    expect(JSON.stringify(request)).not.toContain('out-of-the-command-line')
    const envPath = BOXD_ENV_PRELUDE.exec(request.command[2])?.[1]
    expect(mockBoxdFsWrite).toHaveBeenCalledWith(
      'sb_1',
      envPath,
      Buffer.from("SECRET_VALUE='it'\\''s-out-of-the-command-line'"),
      { mode: 0o600 }
    )
    expect(mockBoxdFsWrite.mock.invocationCallOrder[0]).toBeLessThan(
      mockBoxdStreamExec.mock.invocationCallOrder[0]
    )
    expect(boxdExecCall(0)).toEqual({
      script: 'echo "$SECRET_VALUE"',
      env: { SECRET_VALUE: "it's-out-of-the-command-line" },
    })
    await sandbox.kill()
  })

  it('removes the environment file when the command never starts', async () => {
    const sandbox = await boxdProvider.create('shell')
    mockBoxdStreamExec.mockImplementationOnce(() => {
      throw new Error('exec unavailable')
    })

    const result = await sandbox.runCommand('true', { timeoutMs: 1000, envs: { TOKEN: 'secret' } })

    expect(result).toMatchObject({ exitCode: 1, stderr: 'exec unavailable' })
    const envPath = mockBoxdFsWrite.mock.calls[0][1]
    expect(envPath).toMatch(/^\/tmp\/\.sim-env-/)
    expect(mockBoxdFsRemove).toHaveBeenCalledWith('sb_1', envPath)
    await sandbox.kill()
  })

  it('runs root commands through sudo and sources the caller environment as root', async () => {
    const sandbox = await boxdProvider.create('shell')

    await sandbox.runCommand('apt-get install -y jq', {
      timeoutMs: 1000,
      rootUser: true,
      envs: { DEBIAN_FRONTEND: 'noninteractive' },
    })

    expect(boxdExecCall(0)).toEqual({
      script: 'apt-get install -y jq',
      env: { DEBIAN_FRONTEND: 'noninteractive' },
    })
    expect(mockBoxdStreamExec.mock.calls[0][1].command.slice(0, 4)).toEqual([
      'sudo',
      '-n',
      'bash',
      '-c',
    ])
    await sandbox.kill()
  })

  it('writes an at-most-once command to a file instead of the exec request', async () => {
    const sandbox = await boxdProvider.create('shell')

    await sandbox.runCommand('echo once', { timeoutMs: 1000, atMostOnce: true })

    const commandPath = boxdExecCall(0).env.SIM_COMMAND_PATH
    expect(commandPath).toMatch(/^\/tmp\/\.sim-command-[A-Za-z0-9_-]+\.sh$/)
    expect(boxdExecCall(0).script).toBe('bash "$SIM_COMMAND_PATH"')
    expect(mockBoxdFsWrite).toHaveBeenCalledWith('sb_1', commandPath, Buffer.from('echo once'))
    expect(mockBoxdFsRemove).toHaveBeenCalledWith('sb_1', commandPath)
    await sandbox.kill()
  })

  it('keeps stdout and stderr apart', async () => {
    stubBoxdExec({ stdout: 'out\n', stderr: 'err\n', exitCode: 3 })
    const sandbox = await boxdProvider.create('shell')

    const result = await sandbox.runCommand('run', { timeoutMs: 1000 })

    expect(result).toEqual({ stdout: 'out\n', stderr: 'err\n', exitCode: 3 })
    await sandbox.kill()
  })

  it('closes a hung exec stream when the command times out', async () => {
    const stream = fakeBoxdStream({ hang: true })
    mockBoxdStreamExec.mockReturnValueOnce(stream)
    const sandbox = await boxdProvider.create('shell')

    const result = await sandbox.runCommand('sleep infinity', { timeoutMs: 20 })

    expect(result).toMatchObject({ exitCode: 124, timedOut: true })
    expect(result.stderr).toContain('timed out after 20ms')
    expect(stream.close).toHaveBeenCalled()
    await sandbox.kill()
  })

  it('closes the stream and deletes the machine when the caller aborts', async () => {
    const stream = fakeBoxdStream({ hang: true })
    mockBoxdStreamExec.mockReturnValueOnce(stream)
    const controller = new AbortController()
    const sandbox = await boxdProvider.create('shell')

    const run = sandbox.runCommand('sleep infinity', {
      timeoutMs: 10_000,
      signal: controller.signal,
    })
    controller.abort(new DOMException('user', 'AbortError'))

    await expect(run).rejects.toMatchObject({ name: 'AbortError', message: 'user' })
    expect(stream.close).toHaveBeenCalled()
    await vi.waitFor(() => expect(mockBoxdDelete).toHaveBeenCalledWith('sb_1'))
  })

  it('applies the default process-output cap to command output', async () => {
    stubBoxdExec({ stdout: 'x'.repeat(MAX_SANDBOX_PROCESS_OUTPUT_BYTES + 1) })
    const sandbox = await boxdProvider.create('shell')

    await expect(sandbox.runCommand('emit-output', { timeoutMs: 1000 })).rejects.toMatchObject({
      code: 'sandbox_output_limit_exceeded',
      outputKind: 'process',
      limitBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
    })
    expect(mockBoxdDelete).toHaveBeenCalledTimes(1)
  })

  it('rejects unsafe environment names before starting a process', async () => {
    const sandbox = await boxdProvider.create('shell')

    await expect(
      sandbox.runCommand('true', {
        envs: { 'SAFE\n$(touch /tmp/injected)': 'value' },
        timeoutMs: 1000,
      })
    ).rejects.toThrow(/environment variable names/)
    expect(mockBoxdStreamExec).not.toHaveBeenCalled()
    await sandbox.kill()
  })

  it('treats a machine that is already gone as killed, once', async () => {
    const gone = new Error('machine not found')
    gone.name = 'NotFoundError'
    mockBoxdDelete.mockRejectedValueOnce(gone)
    const sandbox = await boxdProvider.create('shell')

    await sandbox.kill()
    await sandbox.kill()

    expect(mockBoxdDelete).toHaveBeenCalledTimes(1)
  })

  it('sizes an output through a link to a regular file and refuses a link to anything else', async () => {
    const link = (targetType: 'file' | 'directory') => ({ ...boxdStat(7, 'symlink'), targetType })
    mockBoxdFsStat.mockResolvedValueOnce(link('file')).mockResolvedValueOnce(link('directory'))
    const sandbox = await boxdProvider.create('shell')

    await expect(sandbox.getFileSize('/out/linked.txt')).resolves.toBe(7)
    await expect(sandbox.getFileSize('/out/linked-dir')).rejects.toMatchObject({
      code: 'sandbox_output_file_invalid',
    })
    await sandbox.kill()
  })

  it('walks nested directories and follows symlinks to what they point at', async () => {
    const entry = (path: string, type: 'file' | 'directory' | 'symlink', targetType = type) => ({
      name: path.split('/').pop(),
      path,
      ...boxdStat(4, type),
      targetType,
    })
    mockBoxdFsList
      .mockResolvedValueOnce([
        entry('/out/a.txt', 'file'),
        entry('/out/sub', 'directory'),
        entry('/out/link.txt', 'symlink', 'file'),
        entry('/out/dangling', 'symlink', 'symlink'),
      ])
      .mockResolvedValueOnce([entry('/out/sub/b.txt', 'file')])
    const sandbox = await boxdProvider.create('shell')

    const files = await sandbox.listFiles('/out', { depth: 2 })

    expect(files.map((file) => [file.relativePath, file.kind])).toEqual([
      ['a.txt', 'file'],
      ['sub', 'directory'],
      ['link.txt', 'file'],
      ['sub/b.txt', 'file'],
    ])
    expect(mockBoxdFsList).toHaveBeenNthCalledWith(2, 'sb_1', '/out/sub')
    await sandbox.kill()
  })
})
