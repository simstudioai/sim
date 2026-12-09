/**
 * The provider conformance scenarios: the same input must produce the same
 * `SandboxExecutionResult` on every provider. A divergence here is exactly what would surface as
 * a broken failover mid-incident, so every provider runs one table of scenarios.
 *
 * Two suites register them: `conformance.test.ts` runs E2B and Daytona against their mocked SDKs,
 * and `conformance.integration.ts` runs Kubernetes against a stand-in cluster whose kubelet starts
 * the real `sim-sandbox-agent` for every pod. A scenario's program therefore really produces what
 * its `stub*` calls describe: an SDK fixture scripts that outcome, and the agent fixture leaves it
 * to the program.
 */
import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { envMock } from '@sim/testing/mocks/env.mock'
import { beforeEach, expect, it, type Mock, vi } from 'vitest'
import { CodeLanguage } from '@/lib/execution/languages'
import {
  executeInSandbox,
  executeShellInSandbox,
  SIM_RESULT_PREFIX,
  withPiSandbox,
} from '@/lib/execution/remote-sandbox'
import {
  MAX_SANDBOX_OUTPUT_BYTES,
  MAX_SANDBOX_OUTPUT_FILES,
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  MAX_SANDBOX_STREAMED_OUTPUT_TAIL_BYTES,
  readTrustedSandboxOutputCost,
} from '@/lib/execution/remote-sandbox/output-limits'
import { SANDBOX_OUTPUT_DIR_SENTINEL } from '@/lib/execution/remote-sandbox/paths'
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
export interface ConformanceProviderFixture {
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

/** The providers a suite runs the scenarios on, each with its fixture. */
export type ConformanceLegs = Array<[SandboxProviderId, ConformanceProviderFixture]>

/** The suite's mocks of the shared layer's own collaborators, which scenarios script. */
export interface ConformanceMocks {
  resolveSandbox: Mock
  provisionRuntime: Mock
  recordSandboxTeardownFailure: Mock
  /** Daytona's buffered command call, which a run without dependencies must never make. */
  executeCommand?: Mock
}

/** Points the shared layer at one provider via the SANDBOX_PROVIDER env var. */
export function useProvider(provider: SandboxProviderId) {
  envMock.env.SANDBOX_PROVIDER = provider
}

/** Writes the code under test asked for, excluding the runtime's own function files. */
function capturedSandboxWrites(fixture: ConformanceProviderFixture): CapturedSandboxWrite[] {
  return fixture.writes().filter((write) => !write.path.includes('.sim-function-'))
}

export function sandboxWriteBuffer(content: unknown): Buffer {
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

/** Empties the directories scenarios write into; run before every scenario. */
export function resetSandboxDirectories(): void {
  for (const directory of [OUT_DIR, MOUNT_DIR, OUTPUTS_DIR]) {
    rmSync(directory, { recursive: true, force: true })
  }
}

/** Removes the scenarios' scratch directory; run once the suite is done. */
export function removeSandboxDirectories(): void {
  rmSync(SANDBOX_DIR, { recursive: true, force: true })
}

/**
 * Budget for a scenario whose subject is not the budget. On the Kubernetes leg it is wall-clock
 * time for a real pod's agent to boot and run the program: 57-270 ms per scenario on an idle
 * laptop, and more on a shared CI runner. 1 s left only a few times that headroom, enough to fail
 * under load; 5 s leaves about 18 times the slowest. The budget-expiry scenarios keep their own
 * 1 s, which they are meant to exhaust.
 */
const SCENARIO_BUDGET_MS = 5_000

/** Headroom for the note `tailStreamedSandboxOutput` prepends when it truncates. */
const TRUNCATION_NOTE_ALLOWANCE_BYTES = 256

/** Registers the shared scenarios for one provider, inside its `sandbox conformance` describe. */
export function conformanceScenarios(
  provider: SandboxProviderId,
  fixture: ConformanceProviderFixture,
  mocks: ConformanceMocks
): void {
  const {
    resolveSandbox: mockResolveSandbox,
    provisionRuntime: mockProvisionRuntime,
    recordSandboxTeardownFailure: mockRecordSandboxTeardownFailure,
  } = mocks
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

  it('creates the output directory before a one-shot shell run fetches URL mounts', async () => {
    // The fetch runs as root and its `mkdir -p` leaves the shared `/tmp/sim` parent root-owned
    // 0755. A provider whose file writes run as the sandbox user (Kubernetes) then cannot create
    // the output directory beside it, so the sentinel has to land first.
    const server = await serveMountedFile(200, 'a,b\n1')
    const stdout = `${SIM_RESULT_PREFIX}null`
    fixture.stubShellCommand('', '', 0)
    fixture.stubShellCommand(stdout, '', 0)
    fixture.stubOutputDirListing([])

    try {
      await executeShellInSandbox({
        code: shellProgram({ stdout }),
        envs: {},
        timeoutMs: SCENARIO_BUDGET_MS,
        sandboxFiles: [{ type: 'url', path: `${MOUNT_DIR}/data/in.csv`, url: server.url }],
        outputSandboxDir: OUTPUTS_DIR,
      })
    } finally {
      await server.close()
    }

    const { launchedAt: fetchLaunchedAt } = fixture.expectCommandEnvironment({
      URL: server.url,
      DST: `${MOUNT_DIR}/data/in.csv`,
    })
    const sentinel = fixture
      .writes()
      .find((write) => write.path === `${OUTPUTS_DIR}/${SANDBOX_OUTPUT_DIR_SENTINEL}`)
    expect(sentinel?.order).toBeLessThan(fetchLaunchedAt)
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
}

/** The `provider-effective sandbox lifetimes` scenario every provider shares. */
export function createDispatchScenario(legs: ConformanceLegs): void {
  it.each(legs)('reports the %s SDK create dispatch time', async (provider, fixture) => {
    useProvider(provider)
    const onProviderRequestStarted = vi.fn()

    await resolveProvider().create('code', { lifetimeMs: 60_000, onProviderRequestStarted })

    expect(onProviderRequestStarted).toHaveBeenCalledOnce()
    expect(onProviderRequestStarted).toHaveBeenCalledWith(expect.any(Number))
    expect(onProviderRequestStarted.mock.invocationCallOrder[0]).toBeLessThan(fixture.createdAt())
  })
}

/** The `custom dependency sets` scenarios every provider shares. */
export function customDependencyScenarios(legs: ConformanceLegs, mocks: ConformanceMocks): void {
  const { resolveSandbox: mockResolveSandbox, provisionRuntime: mockProvisionRuntime } = mocks

  it.each(legs)('honors imageRef for code executions [%s]', async (provider, fixture) => {
    useProvider(provider)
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

  it.each(legs)(
    'refuses to let a sandbox displace the doc image [%s]',
    async (provider, fixture) => {
      useProvider(provider)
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
    }
  )

  it.each(legs)(
    'spends the runtime install out of the caller budget, not on top of it [%s]',
    async (provider, fixture) => {
      useProvider(provider)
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

  it.each(legs)(
    'caps the install at its own ceiling when the budget is generous [%s]',
    async (provider, fixture) => {
      useProvider(provider)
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

  it.each(legs)(
    'uses the env template when nothing is selected [%s]',
    async (provider, fixture) => {
      useProvider(provider)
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
      if (mocks.executeCommand) expect(mocks.executeCommand).not.toHaveBeenCalled()
    }
  )

  it.each(legs)(
    'uses the Mothership image for trusted code and shell executions [%s]',
    async (provider, fixture) => {
      useProvider(provider)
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

  it.each(legs)(
    'does not let a workspace image displace the Mothership image [%s]',
    async (provider, fixture) => {
      useProvider(provider)
      const sandbox = await resolveProvider().create('mothership', {
        imageRef: 'workspace-controlled-image',
      })

      fixture.expectCreatedWithImage(fixture.images.mothership)
      await sandbox.kill()
    }
  )

  it.each(legs)(
    'propagates the execution budget to sandbox lifetime and code timeout [%s]',
    async (provider, fixture) => {
      useProvider(provider)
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

  it.each(legs)('does not raise a sub-15s caller budget [%s]', async (provider, fixture) => {
    useProvider(provider)
    fixture.stubCodeRun(`${SIM_RESULT_PREFIX}null`)

    await executeInSandbox({
      code: pythonProgram({ stdout: `${SIM_RESULT_PREFIX}null` }),
      language: CodeLanguage.Python,
      timeoutMs: 10_000,
    })

    fixture.expectCommandBudget(10_000, 0)
  })
}

/** The `provider selection` scenario every provider shares. */
export function javaScriptPreloadScenario(legs: ConformanceLegs): void {
  it.each(legs)('runs the trusted JavaScript preload on %s', async (provider, fixture) => {
    useProvider(provider)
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
}
