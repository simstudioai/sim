import { posix } from 'node:path'
import { createLogger } from '@sim/logger'
import {
  fileStatResponseSchema,
  lifetimeResponseSchema,
  listFilesResponseSchema,
  NdjsonDecoder,
  type ProcessEvent,
  processEventSchema,
  SANDBOX_AGENT_FILE_SIZE_HEADER,
  SANDBOX_AGENT_MAX_OUTPUT_BYTES,
  SANDBOX_AGENT_MAX_TIMEOUT_MS,
  SANDBOX_AGENT_ROUTES,
  SANDBOX_AGENT_USER,
  type StartProcessRequest,
  sandboxAgentProcessEventsPath,
  sandboxAgentProcessSignalPath,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isTimeoutAbortReason } from '@/lib/core/execution-limits'
import {
  isPayloadSizeLimitError,
  readStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { CodeLanguage } from '@/lib/execution/languages'
import { SandboxLaunchIndeterminateError } from '@/lib/execution/non-retryable-error'
import {
  SandboxAgentClient,
  SandboxAgentRequestError,
} from '@/lib/execution/remote-sandbox/agent/client'
import { type CodeRunOptions, runCodeAsProcess } from '@/lib/execution/remote-sandbox/code-process'
import {
  appendStreamedSandboxOutput,
  MAX_SANDBOX_OUTPUT_BYTES,
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  SandboxOutputFileError,
  SandboxOutputLimitError,
  SandboxProcessOutputBudget,
  tailStreamedSandboxOutput,
} from '@/lib/execution/remote-sandbox/output-limits'
import { resolveSandboxDirectoryEntryPath } from '@/lib/execution/remote-sandbox/paths'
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

/** Name used in launch-indeterminate errors; the handle does not know which control plane made the sandbox. */
const PROVIDER_LABEL = 'The sandbox agent'

/** Reconnects a single command may make after its event stream drops. */
const MAX_STREAM_RECONNECTS = 20

/** How long a cancelled command may take to report its exit before the cancellation returns. */
const CANCEL_SETTLE_MS = 5_000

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
   * Enables session semantics: {@link SandboxHandle.extendLifetime}, {@link SandboxHandle.outlives},
   * and {@link SandboxHandle.verifiesCliAtLaunch}.
   */
  session?: boolean
  /** The agent's self-termination deadline when the handle was made. */
  expiresAtMs: number
  /**
   * Home directory of the identity code runs as; relative file paths resolve against it, as on
   * E2B. Only an unprivileged agent (a developer machine or CI) has one other than `/home/user`.
   */
  userHome?: string
  /** Provider teardown (for Kubernetes, deleting the pod). */
  kill(): Promise<void>
}

type TerminalEvent = Extract<ProcessEvent, { type: 'exit' | 'rejected' }>

/** The stream ended or broke before a terminal event; the process may still be running. */
class StreamInterruptedError extends Error {
  constructor(cause?: unknown) {
    super('Sandbox agent event stream ended before the process finished', { cause })
    this.name = 'StreamInterruptedError'
  }
}

/** Wraps a body so it errors unless exactly `expectedBytes` arrive. */
function exactLength(
  body: ReadableStream<Uint8Array>,
  expectedBytes: number
): ReadableStream<Uint8Array> {
  let received = 0
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength
        if (received > expectedBytes) {
          controller.error(new Error('Sandbox agent sent more bytes than the file held'))
          return
        }
        controller.enqueue(chunk)
      },
      flush(controller) {
        if (received !== expectedBytes) {
          controller.error(new Error('Sandbox agent file read was truncated'))
        }
      },
    })
  )
}

class AgentSandboxHandle implements SandboxHandle {
  readonly sandboxId: string
  readonly verifiesCliAtLaunch: boolean
  readonly extendLifetime?: (lifetimeMs: number) => Promise<void>
  readonly outlives?: (lifetimeMs: number, fromMs: number) => boolean
  private readonly client: SandboxAgentClient
  private readonly language: CodeLanguage
  private readonly home: string
  private deadlineAtMs: number
  private killPromise: Promise<void> | null = null
  private killed = false

  constructor(private readonly connection: AgentSandboxConnection) {
    this.sandboxId = connection.sandboxId
    this.client = new SandboxAgentClient(connection.baseUrl, connection.token)
    this.language = connection.language ?? CodeLanguage.Python
    this.home = connection.userHome ?? SANDBOX_AGENT_USER.home
    this.deadlineAtMs = connection.expiresAtMs
    this.verifiesCliAtLaunch = connection.session === true
    if (connection.session) {
      this.outlives = (lifetimeMs, fromMs) => this.deadlineAtMs >= fromMs + lifetimeMs
      this.extendLifetime = (lifetimeMs) => this.extendDeadline(lifetimeMs)
    }
  }

  private async extendDeadline(lifetimeMs: number): Promise<void> {
    const now = Date.now()
    if (this.deadlineAtMs >= now + lifetimeMs) return
    const granted = lifetimeResponseSchema.parse(
      await this.client.requestJson(SANDBOX_AGENT_ROUTES.lifetime, {
        method: 'POST',
        json: { expiresAtMs: now + lifetimeMs },
        retry: true,
      })
    )
    this.deadlineAtMs = Math.max(this.deadlineAtMs, granted.expiresAtMs)
  }

  /** Absolute paths pass through; relative ones resolve against the user's home, as on E2B. */
  private resolve(path: string): string {
    return path.startsWith('/') ? path : posix.join(this.home, path)
  }

  runCode(code: string, options: CodeRunOptions): Promise<SandboxCodeResult> {
    return runCodeAsProcess(
      {
        writeFile: (path, content) => this.writeFile(path, content),
        removeFile: (path) => this.removeFile(path),
        run: (command, runOptions) => this.runCommand(command, runOptions),
      },
      this.language,
      code,
      options
    )
  }

  /**
   * Launches under a fresh processKey and follows its event stream, reattaching from the last
   * sequence number whenever the stream drops. The key makes every start and reattach safe to
   * repeat: the agent launches a key at most once, so `atMostOnce` holds through any transport
   * failure. When the outcome can no longer be observed, an `atMostOnce` command fails with
   * {@link SandboxLaunchIndeterminateError} rather than being run again.
   */
  async runCommand(command: string, options: RunCommandOptions): Promise<SandboxCommandResult> {
    options.signal?.throwIfAborted()
    const processKey = generateId()
    const maxOutputBytes = options.maxOutputBytes ?? MAX_SANDBOX_PROCESS_OUTPUT_BYTES
    const timeoutMs = Math.max(
      1,
      Math.min(Math.ceil(options.timeoutMs), SANDBOX_AGENT_MAX_TIMEOUT_MS)
    )
    const request: StartProcessRequest = {
      processKey,
      shell: command,
      envs: options.envs ?? {},
      user: options.rootUser ? 'root' : 'user',
      timeoutMs,
      maxOutputBytes: Math.min(maxOutputBytes, SANDBOX_AGENT_MAX_OUTPUT_BYTES),
      ...(options.verifyCli ? { verifyCli: options.verifyCli } : {}),
    }

    const budget = new SandboxProcessOutputBudget(maxOutputBytes)
    const retainStdout = options.onStdout === undefined
    const retainStderr = options.onStderr === undefined
    let stdout = ''
    let stderr = ''
    let lastSeq = -1
    let started = false

    const collected = () => ({
      stdout: retainStdout ? stdout : tailStreamedSandboxOutput(stdout),
      stderr: retainStderr ? stderr : tailStreamedSandboxOutput(stderr),
    })
    /** Matches the E2B adapter: exit 124, with a note when the command printed nothing to stderr. */
    const timedOutResult = (): SandboxCommandResult => {
      const output = collected()
      return {
        ...output,
        stderr: output.stderr || `Command timed out after ${options.timeoutMs}ms`,
        exitCode: 124,
        timedOut: true,
      }
    }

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
          const isStdout = event.type === 'stdout'
          const callback = isStdout ? options.onStdout : options.onStderr
          callback?.(event.data)
          if (isStdout) {
            stdout = retainStdout
              ? stdout + event.data
              : appendStreamedSandboxOutput(stdout, event.data)
          } else {
            stderr = retainStderr
              ? stderr + event.data
              : appendStreamedSandboxOutput(stderr, event.data)
          }
          return undefined
        }
        default:
          return event
      }
    }

    const follow = async (response: Response): Promise<TerminalEvent> => {
      if (!response.body) throw new StreamInterruptedError()
      const decoder = new NdjsonDecoder()
      try {
        for await (const chunk of response.body) {
          for (const value of decoder.push(chunk)) {
            const terminal = apply(processEventSchema.parse(value))
            if (terminal) return terminal
          }
        }
        decoder.finish()
      } catch (error) {
        if (error instanceof SandboxOutputLimitError) throw error
        throw new StreamInterruptedError(error)
      }
      throw new StreamInterruptedError()
    }

    try {
      let terminal: TerminalEvent | undefined
      let response: Response
      try {
        response = await this.client.request(SANDBOX_AGENT_ROUTES.processes, {
          method: 'POST',
          json: request,
          signal: streamAbort.signal,
          timeout: false,
          retry: true,
        })
      } catch (error) {
        options.signal?.throwIfAborted()
        if (error instanceof SandboxAgentRequestError) throw error
        if (options.atMostOnce)
          throw new SandboxLaunchIndeterminateError(PROVIDER_LABEL, { cause: error })
        throw error
      }

      for (let reconnects = 0; terminal === undefined; reconnects++) {
        try {
          terminal = await follow(response)
        } catch (error) {
          if (!(error instanceof StreamInterruptedError) || options.signal?.aborted) throw error
          if (reconnects >= MAX_STREAM_RECONNECTS) throw this.unobservable(error, started, options)
          logger.warn('Sandbox agent event stream dropped; reattaching to the same process', {
            sandboxId: this.sandboxId,
            processKey,
            lastSeq,
          })
          try {
            response = await this.client.request(sandboxAgentProcessEventsPath(processKey), {
              query: { from: String(lastSeq + 1) },
              signal: streamAbort.signal,
              timeout: false,
              retry: true,
            })
          } catch (reattachError) {
            options.signal?.throwIfAborted()
            throw this.unobservable(reattachError, started, options)
          }
        }
      }

      if (terminal.type === 'rejected') {
        if (terminal.reason === 'cli_stale') throw new SessionCliStaleError()
        if (terminal.reason === 'cli_check_failed') throw new SessionCliVerificationError()
        options.signal?.throwIfAborted()
        throw new Error(
          `Sandbox command did not start (${terminal.reason})${terminal.message ? `: ${terminal.message}` : ''}`
        )
      }
      if (terminal.outputLimitExceeded) {
        throw new SandboxOutputLimitError(maxOutputBytes + 1, maxOutputBytes, 'process')
      }
      if (terminal.timedOut) return timedOutResult()
      return { ...collected(), exitCode: terminal.exitCode }
    } catch (error) {
      if (budget.error || options.signal?.aborted) {
        await this.stopProcess(processKey, lastSeq)
      }
      if (budget.error) throw budget.error
      if (options.signal?.aborted) {
        // A session caller's own deadline can stop the command before the agent's timeout does,
        // as on E2B; a Stop stays a cancellation.
        if (this.connection.session && isTimeoutAbortReason(options.signal.reason)) {
          return timedOutResult()
        }
        throw options.signal.reason
      }
      throw error
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  /** The process's outcome can no longer be observed; an at-most-once caller must not rerun it. */
  private unobservable(error: unknown, started: boolean, options: RunCommandOptions): Error {
    if (options.atMostOnce)
      return new SandboxLaunchIndeterminateError(PROVIDER_LABEL, { cause: error })
    return new Error(
      `Lost the sandbox command's ${started ? 'output' : 'start'}: ${getErrorMessage(error)}`,
      { cause: error }
    )
  }

  /** Kills a command's process group (or cancels its pending launch) and waits briefly for its exit. */
  private async stopProcess(processKey: string, lastSeq: number): Promise<void> {
    const signal = AbortSignal.timeout(CANCEL_SETTLE_MS)
    try {
      await this.client.request(sandboxAgentProcessSignalPath(processKey), {
        method: 'POST',
        json: { signal: 'SIGKILL' },
        signal,
        retry: true,
      })
      const response = await this.client.request(sandboxAgentProcessEventsPath(processKey), {
        query: { from: String(lastSeq + 1) },
        signal,
        timeout: false,
      })
      await response.body?.pipeTo(new WritableStream())
    } catch (error) {
      logger.warn('Could not confirm a cancelled sandbox command stopped', {
        sandboxId: this.sandboxId,
        processKey,
        error: getErrorMessage(error),
      })
    }
  }

  async getFileSize(path: string): Promise<number> {
    const stat = fileStatResponseSchema.parse(
      await this.client.requestJson(SANDBOX_AGENT_ROUTES.fileStat, {
        query: { path: this.resolve(path) },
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
          path: this.resolve(path),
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
      throw new Error('Sandbox agent file read is missing its size')
    }
    return exactLength(response.body, declared)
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
    const size = await this.getFileSize(path)
    if (size > options.maxBytes) throw new SandboxOutputLimitError(size, options.maxBytes)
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
    await this.client.request(SANDBOX_AGENT_ROUTES.files, {
      method: 'PUT',
      query: { path: this.resolve(path) },
      body: content,
      retry: true,
    })
  }

  async writeFileStream(
    path: string,
    content: ReadableStream<Uint8Array>,
    options: { signal: AbortSignal }
  ): Promise<void> {
    options.signal.throwIfAborted()
    await this.client.request(SANDBOX_AGENT_ROUTES.files, {
      method: 'PUT',
      query: { path: this.resolve(path) },
      body: content,
      signal: options.signal,
      timeout: false,
    })
    options.signal.throwIfAborted()
  }

  async removeFile(path: string): Promise<void> {
    await this.client.request(SANDBOX_AGENT_ROUTES.files, {
      method: 'DELETE',
      query: { path: this.resolve(path) },
      retry: true,
    })
  }

  async listFiles(path: string, options?: { depth?: number }): Promise<SandboxDirectoryEntry[]> {
    const listing = listFilesResponseSchema.parse(
      await this.client.requestJson(SANDBOX_AGENT_ROUTES.fileList, {
        query: {
          path: this.resolve(path),
          ...(options?.depth !== undefined ? { depth: String(options.depth) } : {}),
        },
        retry: true,
      })
    )
    const directory = this.resolve(path)
    const entries: SandboxDirectoryEntry[] = []
    for (const entry of listing.entries) {
      const resolved = resolveSandboxDirectoryEntryPath(directory, entry.path)
      if (!resolved) continue
      entries.push({ ...resolved, kind: entry.kind, size: entry.size })
    }
    return entries
  }

  async kill(): Promise<void> {
    if (this.killed) return
    this.killPromise ??= this.connection
      .kill()
      .then(() => {
        this.killed = true
      })
      .finally(() => {
        if (!this.killed) this.killPromise = null
      })
    await this.killPromise
  }
}

/**
 * A {@link SandboxHandle} over `sim-sandbox-agent`'s protocol, independent of the control plane
 * that created the sandbox. `runCode` runs exactly as the E2B adapter's does (the same files,
 * preload, and failure parsing, via {@link runCodeAsProcess}); commands and file operations go to
 * the agent over HTTP. File streaming is always available, as workbench uploads require. Every
 * file operation uses the agent's default `user` identity, as E2B's files API acts as the sandbox
 * user: the agent runs it in its unprivileged file worker, so the kernel's permission checks apply.
 */
export function createAgentSandboxHandle(
  connection: AgentSandboxConnection
): SandboxHandle & Required<Pick<SandboxHandle, 'readFileStream' | 'writeFileStream'>> {
  return new AgentSandboxHandle(connection)
}
