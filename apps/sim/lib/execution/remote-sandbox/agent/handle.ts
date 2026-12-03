import { posix } from 'node:path'
import { createLogger } from '@sim/logger'
import {
  fileStatResponseSchema,
  lifetimeResponseSchema,
  listFilesResponseSchema,
  NdjsonDecodeError,
  type ProcessEvent,
  readProcessEvents,
  SANDBOX_AGENT_FILE_SIZE_HEADER,
  SANDBOX_AGENT_HEARTBEAT_MS,
  SANDBOX_AGENT_MAX_OUTPUT_BYTES,
  SANDBOX_AGENT_MAX_TIMEOUT_MS,
  SANDBOX_AGENT_ROUTES,
  type StartProcessRequest,
  sandboxAgentProcessEventsPath,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { backoffWithJitter } from '@sim/utils/retry'
import { ZodError } from 'zod'
import { isTimeoutAbortReason } from '@/lib/core/execution-limits'
import {
  isPayloadSizeLimitError,
  readStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { CodeLanguage } from '@/lib/execution/languages'
import {
  SandboxAgentClient,
  SandboxAgentRequestError,
} from '@/lib/execution/remote-sandbox/agent/client'
import { type CodeRunOptions, runCodeAsProcess } from '@/lib/execution/remote-sandbox/code-process'
import {
  providerLimitCommandResult,
  settleClaimedSandboxProcess,
  throwIfLaunchIndeterminate,
  timedOutCommandResult,
} from '@/lib/execution/remote-sandbox/command-process'
import { preserveLoginShellPath } from '@/lib/execution/remote-sandbox/login-shell'
import { recordSandboxProcess } from '@/lib/execution/remote-sandbox/observer'
import {
  createStreamedOutputCollector,
  MAX_SANDBOX_OUTPUT_BYTES,
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  SandboxOutputFileError,
  SandboxOutputLimitError,
  SandboxProcessOutputBudget,
} from '@/lib/execution/remote-sandbox/output-limits'
import { resolveSandboxDirectoryEntryPath } from '@/lib/execution/remote-sandbox/paths'
import { assertSafeProcessEnvironment } from '@/lib/execution/remote-sandbox/process-environment'
import {
  SessionCliStaleError,
  SessionCliVerificationError,
} from '@/lib/execution/remote-sandbox/session-cli'
import type {
  RunCommandOptions,
  SandboxCodeResult,
  SandboxCommandResult,
  SandboxDirectoryEntry,
  SandboxHandle,
} from '@/lib/execution/remote-sandbox/types'

const logger = createLogger('AgentSandboxHandle')

/** Launch-indeterminate errors name the agent: the handle does not know its control plane. */
const PROVIDER_LABEL = 'The sandbox agent'

/** Consecutive reattaches without new events before a command's outcome counts as lost. */
const MAX_STREAM_REATTACHES = 5
const REATTACH_BACKOFF = { baseMs: 250, maxMs: 5_000 }

/** An event stream silent for three heartbeats is dead, even if its socket never closes. */
const STREAM_IDLE_MS = 3 * SANDBOX_AGENT_HEARTBEAT_MS

/** A file body stalled this long fails, as E2B's `streamIdleTimeoutMs` does. */
const FILE_STREAM_IDLE_MS = 120_000

/**
 * Most bytes read from a directory listing: its entry cap at generous path lengths, plus the
 * JSON envelope around them.
 */
const MAX_LISTING_BYTES = 16 * 1024 * 1024 + 64 * 1024

/** How long a cancelled command may take to confirm its exit. */
const CANCEL_SETTLE_MS = 5_000

const PATH_ALIAS_PREFIX = '__SIM_COMMAND_PATH'

const SANDBOX_LIFETIME_LIMIT_ERROR =
  'The sandbox reached the end of its lifetime before this command finished. The workflow timeout may be longer, but this Function call must finish within the sandbox lifetime.'

/** How to reach one sandbox's agent, supplied by the control plane that created the sandbox. */
export interface AgentSandboxConnection {
  sandboxId: string
  /** Agent base URL, such as `http://10.0.3.17:49983`. */
  baseUrl: string
  /** Plaintext bearer token. The agent holds only its digest. */
  token: string
  /** Bound at create, per {@link SandboxHandle.runCode}. Defaults to Python. */
  language?: CodeLanguage
  /**
   * The session this sandbox serves. Present exactly for session sandboxes, and enables session
   * semantics: {@link SandboxHandle.extendLifetime}, {@link SandboxHandle.outlives},
   * {@link SandboxHandle.verifiesCliAtLaunch}, and commands that are claimed, settled with their
   * whole process tree, and stoppable by `stopSessionProcess` (see
   * {@link SandboxAgentClient.stopProcess}), as on E2B.
   */
  sessionKey?: string
  /** The agent's self-termination deadline when the handle was made, by the caller's clock. */
  expiresAtMs: number
  /**
   * Latest deadline the control plane allows (for Kubernetes, the pod's `activeDeadlineSeconds`).
   * {@link SandboxHandle.extendLifetime} never asks the agent for more. Unbounded when omitted.
   */
  maxExpiresAtMs?: number
  /**
   * Runs before the agent is asked to live until `expiresAtMs` (by the caller's clock, already
   * clamped to {@link maxExpiresAtMs}), so the control plane records the deadline first and a
   * sweep that reads only the control plane never reaps a sandbox whose agent was told to stay
   * up. A rejection fails the extension without contacting the agent.
   */
  beforeLifetimeExtended?(expiresAtMs: number): Promise<void>
  /** Provider teardown (for Kubernetes, deleting the pod). */
  kill(): Promise<void>
}

type TerminalEvent = Extract<ProcessEvent, { type: 'exit' | 'rejected' }>

/** The stream ended, broke, or went silent before a terminal event; the process may still run. */
class StreamInterruptedError extends Error {
  constructor(cause?: unknown) {
    super('Sandbox agent event stream ended before the process finished', { cause })
    this.name = 'StreamInterruptedError'
  }
}

/** The caller's `onStdout`/`onStderr` threw; carries its error, which the command rethrows. */
class OutputCallbackError extends Error {
  constructor(cause: unknown) {
    super('Sandbox command output callback failed', { cause })
    this.name = 'OutputCallbackError'
  }
}

/**
 * Normalizes an absolute path, as E2B accepts `..` in one; the agent refuses any `..` that still
 * reaches it. A relative path is sent as is: the agent resolves it against the sandbox user's
 * home, as E2B's `envd` does.
 */
function agentFilePath(path: string): string {
  return path.startsWith('/') ? posix.normalize(path) : path
}

/** Reads the next chunk, failing with `onIdle()` (after cancelling) when none arrives in time. */
async function readWithin<T>(
  reader: ReadableStreamDefaultReader<T>,
  idleMs: number,
  onIdle: () => Error
): Promise<ReadableStreamReadResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => {})
      reject(onIdle())
    }, idleMs)
  })
  try {
    return await Promise.race([reader.read(), idle])
  } finally {
    clearTimeout(timer)
  }
}

/** A reader's chunks, failing with `onIdle()` when one takes longer than `idleMs`. */
async function* chunksWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs: number,
  onIdle: () => Error
): AsyncGenerator<Uint8Array, void, undefined> {
  while (true) {
    const { value, done } = await readWithin(reader, idleMs, onIdle)
    if (done) return
    yield value
  }
}

/**
 * Wraps a file body so it errors unless exactly `expectedBytes` arrive, and when no chunk arrives
 * for {@link FILE_STREAM_IDLE_MS}. Cancelling the wrapper cancels the request.
 */
function checkedFileBody(
  body: ReadableStream<Uint8Array>,
  expectedBytes: number
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let received = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await readWithin(
        reader,
        FILE_STREAM_IDLE_MS,
        () => new Error('Sandbox agent file read stalled')
      )
      if (done) {
        if (received !== expectedBytes) {
          controller.error(new Error('Sandbox agent file read was truncated'))
        } else {
          controller.close()
        }
        return
      }
      received += value.byteLength
      if (received > expectedBytes) {
        await reader.cancel()
        controller.error(new Error('Sandbox agent sent more bytes than the file held'))
        return
      }
      controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

class AgentSandboxHandle implements SandboxHandle {
  readonly sandboxId: string
  readonly verifiesCliAtLaunch: boolean
  readonly extendLifetime?: (lifetimeMs: number) => Promise<void>
  readonly outlives?: (lifetimeMs: number, fromMs: number) => boolean
  private readonly client: SandboxAgentClient
  private readonly language: CodeLanguage
  private readonly sessionKey?: string
  private deadlineAtMs: number
  private killPromise: Promise<void> | null = null

  constructor(private readonly connection: AgentSandboxConnection) {
    this.sandboxId = connection.sandboxId
    this.client = new SandboxAgentClient(connection.baseUrl, connection.token)
    this.language = connection.language ?? CodeLanguage.Python
    this.sessionKey = connection.sessionKey
    this.deadlineAtMs = connection.expiresAtMs
    this.verifiesCliAtLaunch = connection.sessionKey !== undefined
    if (connection.sessionKey !== undefined) {
      this.outlives = (lifetimeMs, fromMs) => this.deadlineAtMs >= fromMs + lifetimeMs
      this.extendLifetime = (lifetimeMs) => this.extendDeadline(lifetimeMs)
    }
  }

  /**
   * Asks for `lifetimeMs` more, clamped to {@link AgentSandboxConnection.maxExpiresAtMs}. The
   * control plane hears the resulting deadline by this process's clock first; the agent is asked
   * by duration and answers with what remains by its own clock, so an extension does not depend
   * on the pod's clock agreeing with this one. (The deadline a pod starts with is an instant by
   * this process's clock; a provider seeds a reused sandbox's deadline from the agent for that
   * reason.) The deadline recorded here counts from before the request was sent, which can only
   * underestimate it.
   */
  private async extendDeadline(lifetimeMs: number): Promise<void> {
    const sentAtMs = Date.now()
    const maxExpiresAtMs = this.connection.maxExpiresAtMs ?? Number.POSITIVE_INFINITY
    const requestedAtMs = Math.min(sentAtMs + lifetimeMs, maxExpiresAtMs)
    if (this.deadlineAtMs >= requestedAtMs) return
    await this.connection.beforeLifetimeExtended?.(requestedAtMs)
    const granted = lifetimeResponseSchema.parse(
      await this.client.requestJson(SANDBOX_AGENT_ROUTES.lifetime, {
        method: 'POST',
        json: {
          ttlMs: Math.max(
            1,
            Math.min(Math.ceil(requestedAtMs - sentAtMs), SANDBOX_AGENT_MAX_TIMEOUT_MS)
          ),
        },
        retry: true,
      })
    )
    this.deadlineAtMs = Math.max(
      this.deadlineAtMs,
      Math.min(sentAtMs + granted.remainingMs, maxExpiresAtMs)
    )
  }

  /**
   * A one-shot sandbox is deleted after its run, taking the code files with it, so only a session
   * sandbox (which later runs share) removes them.
   */
  runCode(code: string, options: CodeRunOptions): Promise<SandboxCodeResult> {
    return runCodeAsProcess(
      {
        writeFile: (path, content) => this.writeFile(path, content),
        ...(this.sessionKey !== undefined
          ? { removeFile: (path: string) => this.removeFile(path) }
          : {}),
        run: (command, runOptions) => this.runCommand(command, runOptions),
      },
      this.language,
      code,
      options,
      {
        name: 'SandboxLifetimeLimitError',
        value: SANDBOX_LIFETIME_LIMIT_ERROR,
        traceback: SANDBOX_LIFETIME_LIMIT_ERROR,
      }
    )
  }

  /**
   * The command's outcome can no longer be observed. Past the sandbox deadline that is its
   * lifetime ending; otherwise an at-most-once caller gets an indeterminate failure rather than
   * a rerun, and anyone else a plain error.
   */
  private outcomeLost(
    error: unknown,
    started: boolean,
    options: RunCommandOptions
  ): SandboxCommandResult {
    if (Date.now() >= this.deadlineAtMs) {
      return providerLimitCommandResult(SANDBOX_LIFETIME_LIMIT_ERROR)
    }
    throwIfLaunchIndeterminate(PROVIDER_LABEL, error, options.atMostOnce)
    throw new Error(
      `Lost the sandbox command's ${started ? 'output' : 'start'}: ${getErrorMessage(error)}`,
      { cause: error }
    )
  }

  /**
   * Launches under a fresh processKey and follows its event stream, reattaching from the last
   * sequence number whenever the stream drops or goes silent. The key makes every start and
   * reattach safe to repeat (the agent launches a key at most once), so `atMostOnce` holds
   * through any transport failure. A session command is claimed before launch and settled (or
   * reported unsettled) after, exactly as E2B's session commands are, and the agent kills its
   * whole process tree before reporting its exit.
   */
  async runCommand(command: string, options: RunCommandOptions): Promise<SandboxCommandResult> {
    options.signal?.throwIfAborted()
    assertSafeProcessEnvironment(options.envs)
    const prepared = preserveLoginShellPath(command, options.envs, PATH_ALIAS_PREFIX)
    const processKey = generateId()
    const sessionKey = this.sessionKey
    /** A session command is claimed before launch and settled after, as on E2B. */
    const recorded = sessionKey !== undefined
    const outputLimit = Math.min(
      options.maxOutputBytes ?? MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
      SANDBOX_AGENT_MAX_OUTPUT_BYTES
    )
    const request: StartProcessRequest = {
      processKey,
      shell: prepared.command,
      envs: prepared.envs ?? {},
      user: options.rootUser ? 'root' : 'user',
      timeoutMs: Math.max(1, Math.min(Math.ceil(options.timeoutMs), SANDBOX_AGENT_MAX_TIMEOUT_MS)),
      maxOutputBytes: outputLimit,
      ...(options.verifyCli ? { verifyCli: options.verifyCli } : {}),
      ...(recorded ? { reapDescendants: true } : {}),
    }

    const budget = new SandboxProcessOutputBudget(outputLimit)
    const stdout = createStreamedOutputCollector(options.onStdout === undefined)
    const stderr = createStreamedOutputCollector(options.onStderr === undefined)
    let lastSeq = -1
    let started = false
    /** True once the agent has reported this command finished (or its stop confirmed it). */
    let settled = false
    let stopping: Promise<boolean> | undefined
    /** Stops the command at most once; resolves true once its exit is confirmed. */
    const stop = () =>
      (stopping ??= this.client.stopProcess(
        processKey,
        lastSeq + 1,
        AbortSignal.timeout(CANCEL_SETTLE_MS)
      ))

    const collected = () => ({ stdout: stdout.result(), stderr: stderr.result() })
    const timedOutResult = () => timedOutCommandResult(collected(), options.timeoutMs)

    const streamAbort = new AbortController()
    const onAbort = () => streamAbort.abort(options.signal?.reason)
    options.signal?.addEventListener('abort', onAbort, { once: true })

    const apply = (event: ProcessEvent): TerminalEvent | undefined => {
      if (event.type === 'heartbeat' || event.seq <= lastSeq) return undefined
      lastSeq = event.seq
      switch (event.type) {
        case 'started':
          started = true
          return undefined
        case 'stdout':
        case 'stderr': {
          budget.add(event.data)
          const output = event.type === 'stdout' ? stdout : stderr
          const callback = event.type === 'stdout' ? options.onStdout : options.onStderr
          try {
            callback?.(event.data)
          } catch (error) {
            throw new OutputCallbackError(error)
          }
          output.append(event.data)
          return undefined
        }
        default:
          return event
      }
    }

    /** Follows one response; protocol violations fail fast rather than being retried. */
    const follow = async (response: Response): Promise<TerminalEvent> => {
      if (!response.body) throw new StreamInterruptedError()
      const reader = response.body.getReader()
      const chunks = chunksWithin(
        reader,
        STREAM_IDLE_MS,
        () => new StreamInterruptedError(new Error('No heartbeat from the sandbox agent'))
      )
      try {
        for await (const event of readProcessEvents(chunks)) {
          const terminal = apply(event)
          if (terminal) return terminal
        }
      } catch (error) {
        if (
          error instanceof SandboxOutputLimitError ||
          error instanceof OutputCallbackError ||
          error instanceof StreamInterruptedError ||
          error instanceof ZodError ||
          error instanceof NdjsonDecodeError
        ) {
          throw error
        }
        throw new StreamInterruptedError(error)
      } finally {
        // However the follow ends, its stream is released, so no response outlives it.
        await reader.cancel().catch(() => {})
      }
      throw new StreamInterruptedError()
    }

    if (recorded) {
      await recordSandboxProcess({ id: processKey, sandboxId: this.sandboxId, sessionKey })
    }
    try {
      options.signal?.throwIfAborted()
      let response: Response
      try {
        response = await this.client.request(SANDBOX_AGENT_ROUTES.processes, {
          method: 'POST',
          json: request,
          signal: streamAbort.signal,
          timeout: false,
          headersTimeoutMs: STREAM_IDLE_MS,
          retry: true,
        })
      } catch (error) {
        options.signal?.throwIfAborted()
        // A protocol refusal ran nothing; an unrecognized error status says nothing either way.
        if (error instanceof SandboxAgentRequestError && error.code !== 'unknown') {
          settled = true
          throw error
        }
        return this.outcomeLost(error, false, options)
      }

      let terminal: TerminalEvent | undefined
      let fruitlessReattaches = 0
      while (terminal === undefined) {
        const seqBefore = lastSeq
        try {
          terminal = await follow(response)
        } catch (error) {
          if (error instanceof ZodError || error instanceof NdjsonDecodeError) {
            return this.outcomeLost(error, started, options)
          }
          if (!(error instanceof StreamInterruptedError) || options.signal?.aborted) throw error
          fruitlessReattaches = lastSeq > seqBefore ? 1 : fruitlessReattaches + 1
          if (fruitlessReattaches > MAX_STREAM_REATTACHES) {
            return this.outcomeLost(error, started, options)
          }
          logger.warn('Sandbox agent event stream dropped; reattaching to the same process', {
            sandboxId: this.sandboxId,
            processKey,
            lastSeq,
          })
          await interruptibleSleep(
            backoffWithJitter(fruitlessReattaches, null, REATTACH_BACKOFF),
            options.signal
          )
          options.signal?.throwIfAborted()
          try {
            response = await this.client.request(sandboxAgentProcessEventsPath(processKey), {
              query: { from: String(lastSeq + 1) },
              signal: streamAbort.signal,
              timeout: false,
              headersTimeoutMs: STREAM_IDLE_MS,
              retry: true,
            })
          } catch (reattachError) {
            options.signal?.throwIfAborted()
            return this.outcomeLost(reattachError, started, options)
          }
        }
      }
      settled = true

      if (terminal.type === 'rejected') {
        if (terminal.reason === 'cli_stale') throw new SessionCliStaleError()
        if (terminal.reason === 'cli_check_failed') throw new SessionCliVerificationError()
        options.signal?.throwIfAborted()
        // The agent cancels a launch still in progress when the sandbox's lifetime runs out.
        if (terminal.reason === 'cancelled' && Date.now() >= this.deadlineAtMs) {
          return providerLimitCommandResult(SANDBOX_LIFETIME_LIMIT_ERROR)
        }
        throw new Error(
          `Sandbox command did not start (${terminal.reason})${terminal.message ? `: ${terminal.message}` : ''}`
        )
      }
      if (terminal.lifetimeExpired) return providerLimitCommandResult(SANDBOX_LIFETIME_LIMIT_ERROR)
      if (terminal.outputLimitExceeded) {
        throw new SandboxOutputLimitError(outputLimit + 1, outputLimit, 'process')
      }
      if (terminal.timedOut) return timedOutResult()
      return { ...collected(), exitCode: terminal.exitCode }
    } catch (error) {
      const callbackError = error instanceof OutputCallbackError ? error : undefined
      if (!settled && (budget.error || callbackError || options.signal?.aborted)) {
        settled = await stop()
      }
      if (budget.error) throw budget.error
      if (callbackError) throw callbackError.cause
      if (options.signal?.aborted) {
        // A session caller's own deadline can stop the command before the agent's timeout does,
        // as on E2B; a Stop stays a cancellation.
        if (recorded && isTimeoutAbortReason(options.signal.reason)) {
          return timedOutResult()
        }
        throw options.signal.reason
      }
      throw error
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      // A session command settles as E2B's do: one the agent has not reported finished is stopped
      // first (unless a stop was already tried), and one whose exit cannot be confirmed fails.
      if (recorded) {
        await settleClaimedSandboxProcess(processKey, async () => {
          if (!settled && !(await stop())) throw new Error('Sandbox command exit is unconfirmed')
        })
      }
    }
  }

  async getFileSize(path: string): Promise<number> {
    const stat = fileStatResponseSchema.parse(
      await this.client.requestJson(SANDBOX_AGENT_ROUTES.fileStat, {
        query: { path: agentFilePath(path) },
        retry: true,
      })
    )
    if (stat.kind !== 'file') throw new SandboxOutputFileError(path)
    return stat.size
  }

  readFile(path: string): Promise<string> {
    return this.readFileWithLimit(path, {
      maxBytes: MAX_SANDBOX_OUTPUT_BYTES,
      encoding: 'utf8',
    }).then(({ content }) => content)
  }

  private async openRead(
    path: string,
    maxBytes: number | undefined,
    signal: AbortSignal | undefined
  ): Promise<ReadableStream<Uint8Array>> {
    let response: Response
    try {
      response = await this.client.request(SANDBOX_AGENT_ROUTES.files, {
        query: {
          path: agentFilePath(path),
          ...(maxBytes !== undefined ? { maxBytes: String(maxBytes) } : {}),
        },
        signal,
        timeout: false,
        retry: true,
      })
    } catch (error) {
      if (error instanceof SandboxAgentRequestError) {
        if (error.code === 'too_large' && maxBytes !== undefined) {
          throw new SandboxOutputLimitError(error.observedBytes ?? maxBytes + 1, maxBytes)
        }
        if (error.code === 'not_a_file') throw new SandboxOutputFileError(path)
      }
      throw error
    }
    const declared = Number(response.headers.get(SANDBOX_AGENT_FILE_SIZE_HEADER))
    if (!response.body || !Number.isSafeInteger(declared) || declared < 0) {
      await response.body?.cancel()
      throw new Error('Sandbox agent file read is missing its size')
    }
    return checkedFileBody(response.body, declared)
  }

  async readFileStream(
    path: string,
    options: { signal: AbortSignal }
  ): Promise<ReadableStream<Uint8Array>> {
    options.signal.throwIfAborted()
    return this.openRead(path, undefined, options.signal)
  }

  async readFileWithLimit(
    path: string,
    options: { maxBytes: number; encoding: 'utf8' | 'base64'; signal?: AbortSignal }
  ): Promise<{ content: string; byteLength: number }> {
    // The agent refuses an oversized file (with its size) or a non-file before sending a byte.
    const stream = await this.openRead(path, options.maxBytes, options.signal)
    try {
      const buffer = await readStreamToBufferWithLimit(stream, {
        maxBytes: options.maxBytes,
        label: 'Sandbox output file',
        signal: options.signal,
      })
      return {
        content: buffer.toString(options.encoding === 'base64' ? 'base64' : 'utf8'),
        byteLength: buffer.byteLength,
      }
    } catch (error) {
      if (isPayloadSizeLimitError(error)) {
        throw new SandboxOutputLimitError(
          error.observedBytes ?? options.maxBytes + 1,
          options.maxBytes
        )
      }
      throw error
    }
  }

  async writeFile(path: string, content: string | ArrayBuffer): Promise<void> {
    const response = await this.client.request(SANDBOX_AGENT_ROUTES.files, {
      method: 'PUT',
      query: { path: agentFilePath(path) },
      body: content,
      retry: true,
    })
    await response.body?.cancel()
  }

  async writeFileStream(
    path: string,
    content: ReadableStream<Uint8Array>,
    options: { signal: AbortSignal }
  ): Promise<void> {
    options.signal.throwIfAborted()
    const response = await this.client.request(SANDBOX_AGENT_ROUTES.files, {
      method: 'PUT',
      query: { path: agentFilePath(path) },
      body: content,
      signal: options.signal,
      timeout: false,
    })
    await response.body?.cancel()
    options.signal.throwIfAborted()
  }

  async removeFile(path: string): Promise<void> {
    const response = await this.client.request(SANDBOX_AGENT_ROUTES.files, {
      method: 'DELETE',
      query: { path: agentFilePath(path) },
      retry: true,
    })
    await response.body?.cancel()
  }

  async listFiles(path: string, options?: { depth?: number }): Promise<SandboxDirectoryEntry[]> {
    const directory = agentFilePath(path)
    const listing = listFilesResponseSchema.parse(
      await this.client.requestJson(SANDBOX_AGENT_ROUTES.fileList, {
        query: {
          path: directory,
          ...(options?.depth !== undefined ? { depth: String(options.depth) } : {}),
        },
        retry: true,
        maxBytes: MAX_LISTING_BYTES,
      })
    )
    const entries: SandboxDirectoryEntry[] = []
    for (const entry of listing.entries) {
      const resolved = resolveSandboxDirectoryEntryPath(directory, entry.path)
      if (!resolved) continue
      entries.push({ ...resolved, kind: entry.kind, size: entry.size })
    }
    return entries
  }

  /** Tears the sandbox down once; a failed teardown can be retried. */
  async kill(): Promise<void> {
    this.killPromise ??= this.connection.kill().catch((error: unknown) => {
      this.killPromise = null
      throw error
    })
    await this.killPromise
  }
}

/**
 * A {@link SandboxHandle} over `sim-sandbox-agent`'s protocol, independent of the control plane
 * that created the sandbox. `runCode` runs exactly as the E2B adapter's does (the same files,
 * preload, and failure parsing, via {@link runCodeAsProcess}); commands run in a login shell
 * with E2B's PATH handling; file operations go to the agent over HTTP, which runs them as the
 * sandbox user. File streaming is always available, as workbench uploads require.
 */
export function createAgentSandboxHandle(
  connection: AgentSandboxConnection
): SandboxHandle & Required<Pick<SandboxHandle, 'readFileStream' | 'writeFileStream'>> {
  return new AgentSandboxHandle(connection)
}
