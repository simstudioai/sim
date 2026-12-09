import { posix } from 'node:path'
import {
  fileStatResponseSchema,
  lifetimeResponseSchema,
  listFilesResponseSchema,
  SANDBOX_AGENT_FILE_SIZE_HEADER,
  SANDBOX_AGENT_MAX_TIMEOUT_MS,
  SANDBOX_AGENT_ROUTES,
} from '@sim/sandbox-agent-protocol'
import {
  isPayloadSizeLimitError,
  readStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { CodeLanguage } from '@/lib/execution/languages'
import {
  SandboxAgentClient,
  SandboxAgentRequestError,
} from '@/lib/execution/remote-sandbox/agent/client'
import {
  runAgentCommand,
  SANDBOX_LIFETIME_LIMIT_ERROR,
} from '@/lib/execution/remote-sandbox/agent/command'
import { checkedFileBody } from '@/lib/execution/remote-sandbox/agent/streams'
import { type CodeRunOptions, runCodeAsProcess } from '@/lib/execution/remote-sandbox/code-process'
import {
  MAX_SANDBOX_OUTPUT_BYTES,
  SandboxOutputFileError,
  SandboxOutputLimitError,
} from '@/lib/execution/remote-sandbox/output-limits'
import { resolveSandboxDirectoryEntryPath } from '@/lib/execution/remote-sandbox/paths'
import type {
  RunCommandOptions,
  SandboxCodeResult,
  SandboxCommandResult,
  SandboxDirectoryEntry,
  SandboxHandle,
} from '@/lib/execution/remote-sandbox/types'

/**
 * Most bytes read from a directory listing: its entry cap at generous path lengths, plus the
 * JSON envelope around them.
 */
const MAX_LISTING_BYTES = 16 * 1024 * 1024 + 64 * 1024
/**
 * How long a file read waits for the agent's response headers, which it sends once the file is
 * open; the body then has its own idle bound. Without it an unreachable agent hangs the read.
 */
const FILE_READ_HEADERS_TIMEOUT_MS = 30_000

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
  /** See {@link SandboxHandle.podAddress}. */
  podAddress?: string
}

/**
 * Normalizes an absolute path, as E2B accepts `..` in one; the agent refuses any `..` that still
 * reaches it. A relative path is sent as is: the agent resolves it against the sandbox user's
 * home, as E2B's `envd` does.
 */
function agentFilePath(path: string): string {
  return path.startsWith('/') ? posix.normalize(path) : path
}

class AgentSandboxHandle implements SandboxHandle {
  readonly sandboxId: string
  readonly podAddress?: string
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
    if (connection.podAddress) this.podAddress = connection.podAddress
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
   * Launches under a fresh processKey and follows its event stream; see {@link runAgentCommand}.
   */
  runCommand(command: string, options: RunCommandOptions): Promise<SandboxCommandResult> {
    return runAgentCommand(
      {
        client: this.client,
        sandboxId: this.sandboxId,
        ...(this.sessionKey !== undefined ? { sessionKey: this.sessionKey } : {}),
        deadlineAtMs: () => this.deadlineAtMs,
      },
      command,
      options
    )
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
        headersTimeoutMs: FILE_READ_HEADERS_TIMEOUT_MS,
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
    const declaredHeader = response.headers.get(SANDBOX_AGENT_FILE_SIZE_HEADER)
    // A bare `Number()` reads an absent or blank header as 0 and accepts `0x5` or `5.0`.
    const declared =
      declaredHeader !== null && /^\d+$/.test(declaredHeader) ? Number(declaredHeader) : Number.NaN
    if (!response.body || !Number.isSafeInteger(declared)) {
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
