import { createHash } from 'node:crypto'
import type {
  Sandbox as E2BSandbox,
  SandboxInfo,
  SandboxPaginator,
  Template as E2BTemplate,
} from '@e2b/code-interpreter'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import {
  IMMUTABLE_E2B_TEMPLATE_REF_ERROR,
  immutableE2BTemplateRef,
  isImmutableE2BTemplateRef,
  isValidSandboxReleaseGeneration,
  SANDBOX_RELEASE_GENERATION_ERROR,
} from '@sim/utils/sandbox-references'
import { LRUCache } from 'lru-cache'
import { env } from '@/lib/core/config/env'
import { isTimeoutAbortReason } from '@/lib/core/execution-limits'
import { recordSandboxProviderLimit } from '@/lib/core/execution-limits/metrics'
import {
  isPayloadSizeLimitError,
  readStreamToBufferWithLimit,
} from '@/lib/core/utils/stream-limits'
import { CodeLanguage } from '@/lib/execution/languages'
import {
  isNonRetryableExecutionError,
  SandboxLaunchIndeterminateError,
} from '@/lib/execution/non-retryable-error'
import { classifyInstallOutput, tailBuildLog } from '@/lib/execution/remote-sandbox/build-errors'
import {
  sandboxCliEnvironment,
  sandboxCliToolRecipes,
  sandboxCliVerificationCommand,
} from '@/lib/execution/remote-sandbox/cli-tools.server'
import { type CodeRunOptions, runCodeAsProcess } from '@/lib/execution/remote-sandbox/code-process'
import {
  providerLimitCommandResult,
  settleClaimedSandboxProcess,
  throwIfLaunchIndeterminate,
  timedOutCommandResult,
} from '@/lib/execution/remote-sandbox/command-process'
import {
  FUNCTION_SANDBOX_CPU_COUNT,
  FUNCTION_SANDBOX_MATERIALIZER_REVISION,
  FUNCTION_SANDBOX_MEMORY_MB,
} from '@/lib/execution/remote-sandbox/function-resources'
import { preserveLoginShellPath } from '@/lib/execution/remote-sandbox/login-shell'
import { recordSandboxProcess } from '@/lib/execution/remote-sandbox/observer'
import {
  assertSandboxProcessOutputWithinLimit,
  isSandboxOutputLimitError,
  MAX_SANDBOX_OUTPUT_BYTES,
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  SandboxOutputFileError,
  SandboxOutputLimitError,
  SandboxProcessOutputBudget,
  tailStreamedSandboxOutput,
} from '@/lib/execution/remote-sandbox/output-limits'
import { parseOutputListing } from '@/lib/execution/remote-sandbox/output-listing'
import { resolveSandboxDirectoryEntryPath } from '@/lib/execution/remote-sandbox/paths'
import {
  SessionCliStaleError,
  SessionCliVerificationError,
} from '@/lib/execution/remote-sandbox/session-cli'
import { withSandboxSessionLock } from '@/lib/execution/remote-sandbox/session-lock'
import {
  sessionProcessCommand,
  type SessionProcessIdentity,
  sessionProcessStopCommand,
} from '@/lib/execution/remote-sandbox/session-process'
import {
  quoteDependency,
  type SandboxSpec,
  SIM_DEPS_DIR,
  SIM_NODE_MODULES_DIR,
  systemPackageInstallCommand,
} from '@/lib/execution/remote-sandbox/spec'
import type {
  CreateSandboxOptions,
  PausedSessionSandbox,
  RunCommandOptions,
  SandboxCodeResult,
  SandboxCommandResult,
  SandboxDirectoryEntry,
  SandboxHandle,
  SandboxImageBuild,
  SandboxImageBuilder,
  SandboxImageBuildStatus,
  SandboxImageMaterialization,
  SandboxKind,
  SandboxProvider,
} from '@/lib/execution/remote-sandbox/types'

const logger = createLogger('E2BSandboxProvider')

/** The `Template` callable, threaded in so the SDK stays a dynamic import. */
type TemplateFactory = typeof E2BTemplate

/**
 * Prefix for content-addressed dependency templates. Refs are account-global, so
 * the prefix keeps them clearly attributable and out of the way of hand-built
 * templates.
 */
const SANDBOX_TEMPLATE_PREFIX = 'sim-sbx-'

/**
 * How much of the spec hash goes into the ref. Template names are one namespace
 * across the whole E2B account, and nothing detects a collision — two specs
 * sharing a prefix would build to the same name and silently swap package sets
 * between workspaces. 24 hex chars (96 bits) keeps that out of reach while the
 * complete name stays within E2B's 63-character limit.
 */
const SPEC_HASH_REF_LENGTH = 24

/** Detects a generation accidentally reused with another immutable base. */
const BASE_RELEASE_REF_LENGTH = 12
const MATERIALIZER_REVISION_RADIX = 1000

/** Public provider alias used by builder/task tests and release tooling. */
export const E2B_SANDBOX_MATERIALIZER_REVISION = FUNCTION_SANDBOX_MATERIALIZER_REVISION

/**
 * E2B's continuous-runtime cap on the Pro tier: a running sandbox is killed this long after it
 * last started or resumed, however long its timeout says, and a pause plus resume resets the count.
 */
export const E2B_MAX_SANDBOX_LIFETIME_MS = 24 * 60 * 60 * 1000

/** E2B sends sandbox lifetimes as whole seconds. */
export function resolveE2BSandboxLifetimeMs(lifetimeMs: number): number {
  return Math.min(Math.ceil(lifetimeMs / 1000) * 1000, E2B_MAX_SANDBOX_LIFETIME_MS)
}

const E2B_PROVIDER_LIMIT_ERROR =
  'E2B reached its 24-hour limit for a single sandbox execution. The workflow timeout may be longer, but this Function call must finish within 24 hours.'
const E2B_TIMEOUT_MESSAGE_PATTERN =
  /execution timed out|exceeding ['"]timeoutMs['"]|sandbox (?:was killed|timeout)|end of life/i
const E2B_PROVIDER_LIMIT_CLASSIFICATION_WINDOW_MS = 60_000
const E2B_COMMAND_PATH_ALIAS_PREFIX = '__SIM_E2B_COMMAND_PATH'

function e2bTimeoutMs(timeoutMs: number): number {
  return Math.min(timeoutMs, E2B_MAX_SANDBOX_LIFETIME_MS)
}

function isE2BExecutionTimeout(error: unknown): boolean {
  const name =
    error instanceof Error
      ? error.name
      : isRecordLike(error) && typeof error.name === 'string'
        ? error.name
        : ''
  const message =
    // utils-lint-allow: probes E2B's own error shape — a record-like carrying `message`
    // or `value` — which getErrorMessage cannot express.
    error instanceof Error
      ? error.message
      : isRecordLike(error)
        ? typeof error.message === 'string'
          ? error.message
          : typeof error.value === 'string'
            ? error.value
            : ''
        : ''

  return name === 'TimeoutError' && E2B_TIMEOUT_MESSAGE_PATTERN.test(message)
}

/** Only a command whose own timeout would outlive the cap can have been ended by it. */
function reachedE2BProviderLimit(
  error: unknown,
  providerLimitAtMs: number,
  commandDeadlineAtMs: number | undefined,
  signal?: AbortSignal
): boolean {
  return (
    !signal?.aborted &&
    commandDeadlineAtMs !== undefined &&
    commandDeadlineAtMs >= providerLimitAtMs &&
    Date.now() >= providerLimitAtMs - E2B_PROVIDER_LIMIT_CLASSIFICATION_WINDOW_MS &&
    isE2BExecutionTimeout(error)
  )
}

function functionTemplateRef(): string {
  const templateRef = env.E2B_FUNCTION_TEMPLATE_ID
  if (!templateRef) {
    throw new Error('Function sandbox not configured (E2B_FUNCTION_TEMPLATE_ID is unset)')
  }
  if (!isImmutableE2BTemplateRef(templateRef)) {
    throw new Error(
      `Function sandbox not configured (E2B_FUNCTION_TEMPLATE_ID ${IMMUTABLE_E2B_TEMPLATE_REF_ERROR})`
    )
  }
  return templateRef
}

function functionTemplateReleaseGeneration(): number {
  const generation = env.E2B_FUNCTION_TEMPLATE_GENERATION
  if (!generation) {
    throw new Error('Function sandbox not configured (E2B_FUNCTION_TEMPLATE_GENERATION is unset)')
  }
  if (!isValidSandboxReleaseGeneration(generation)) {
    throw new Error(
      `Function sandbox not configured (E2B_FUNCTION_TEMPLATE_GENERATION ${SANDBOX_RELEASE_GENERATION_ERROR})`
    )
  }
  return Number(generation)
}

export function e2bMaterializationGeneration(
  releaseGeneration: number,
  materializerRevision = E2B_SANDBOX_MATERIALIZER_REVISION
): number {
  if (!isValidSandboxReleaseGeneration(releaseGeneration)) {
    throw new Error(`E2B Function release generation ${SANDBOX_RELEASE_GENERATION_ERROR}`)
  }
  if (
    !Number.isInteger(materializerRevision) ||
    materializerRevision < 0 ||
    materializerRevision >= MATERIALIZER_REVISION_RADIX
  ) {
    throw new Error(`E2B sandbox materializer revision must be between 0 and 999`)
  }
  return releaseGeneration * MATERIALIZER_REVISION_RADIX + materializerRevision
}

export function sandboxImageName(
  specHash: string,
  baseTemplateRef: string,
  materializationGeneration: number
): string {
  const baseRelease = createHash('sha256')
    .update(baseTemplateRef, 'utf8')
    .digest('hex')
    .slice(0, BASE_RELEASE_REF_LENGTH)
  return `${SANDBOX_TEMPLATE_PREFIX}${specHash.slice(0, SPEC_HASH_REF_LENGTH)}-g${materializationGeneration}-${baseRelease}`
}

/** Reads the active monotonic target encoded into an exact custom child reference. */
function sandboxImageGeneration(imageRef: string): number | undefined {
  const match = imageRef.match(/-g(\d+)-[0-9a-f]+:[0-9a-f-]+$/i)
  if (!match) return undefined
  const generation = Number(match[1])
  return Number.isSafeInteger(generation) && generation > 0 ? generation : undefined
}

function currentMaterialization(specHash: string): SandboxImageMaterialization {
  const baseImageRef = functionTemplateRef()
  const generation = e2bMaterializationGeneration(functionTemplateReleaseGeneration())
  return {
    rendererRevision: E2B_SANDBOX_MATERIALIZER_REVISION,
    generation,
    imageRefPrefix: `${sandboxImageName(specHash, baseImageRef, generation)}:`,
    baseImageRef,
  }
}

/**
 * E2B's control-plane base. `ConnectionConfig` derives this internally but is
 * not re-exported by `@e2b/code-interpreter`, and `e2b` itself is only a
 * transitive dependency, so the one endpoint the SDK omits resolves it here.
 */
function e2bApiUrl(): string {
  return `https://api.${env.E2B_DOMAIN || 'e2b.app'}`
}

function templateFor(kind: SandboxKind, imageRef?: string): string {
  if (kind === 'mothership') {
    const template = env.MOTHERSHIP_E2B_TEMPLATE_ID?.trim()
    if (!template) {
      throw new Error('Mothership sandbox not configured (MOTHERSHIP_E2B_TEMPLATE_ID is unset)')
    }
    return template
  }
  if (kind === 'code' || kind === 'shell') functionTemplateReleaseGeneration()
  // A workspace dependency set may only displace the dedicated Function base.
  // Mothership, doc, and Pi keep their vetted images unconditionally, so a
  // user's package list can never land under those server-owned runtimes.
  if (imageRef && (kind === 'code' || kind === 'shell')) {
    return imageRef
  }
  // Document generation uses a dedicated template (python-pptx/docx/openpyxl/
  // reportlab + fonts); shell/code execution use the Function template.
  // Doc fails closed: never run LLM-authored Python in E2B's default template
  // (which is not vetted for this) just because the doc template id is unset.
  if (kind === 'doc') {
    if (!env.MOTHERSHIP_E2B_DOC_TEMPLATE_ID) {
      throw new Error('Document compiler not configured (MOTHERSHIP_E2B_DOC_TEMPLATE_ID is unset)')
    }
    return env.MOTHERSHIP_E2B_DOC_TEMPLATE_ID
  }
  // Pi fails closed for the same reason: the coding agent needs the Pi CLI + git
  // baked into a vetted template, never E2B's default image.
  if (kind === 'pi') {
    if (!env.E2B_PI_TEMPLATE_ID) {
      throw new Error('Pi cloud agent not configured (E2B_PI_TEMPLATE_ID is unset)')
    }
    return env.E2B_PI_TEMPLATE_ID
  }
  return functionTemplateRef()
}

/** Metadata key that tags a sandbox with its owning session for reconnection. */
const E2B_SESSION_METADATA_KEY = 'simSessionKey'
const E2B_SESSION_OWNERSHIP_KEY = 'simSessionOwnership'
const E2B_SESSION_OWNERSHIP_VERSION = 'tracked-v1'

/** The workbench a session lookup last chose on this replica, and that workbench's runtime cap. */
interface SessionSandboxHint {
  sandboxId: string
  providerLimitAtMs: number
}

/**
 * Lets a reused workbench reconnect directly instead of listing the session's sandboxes first. A
 * hint only: other replicas create and reap workbenches, so a reconnect through it that fails for
 * any reason drops it and runs the full lookup. Only a lookup records one, never a create, so a
 * hint is always the oldest workbench a listing returned, the one every replica's lookup chooses.
 * Expires with the workbench: the idle lease plus the paused retention.
 */
const sessionSandboxHints = new LRUCache<string, SessionSandboxHint>({
  max: 10_000,
  ttl: 20 * 60_000,
})

async function listAllSandboxes(paginator: SandboxPaginator): Promise<SandboxInfo[]> {
  const sandboxes = await paginator.nextItems()
  while (paginator.hasNext) sandboxes.push(...(await paginator.nextItems()))
  return sandboxes
}

/**
 * What a session command's launcher recorded: whether the deployment CLI it verified had changed
 * (absent when it matched), whether it failed to create the output directory (either way it started
 * nothing), and the output directory's listing once the command exited.
 */
interface SessionCommandReceipt {
  cli?: 'stale' | 'failed'
  output?: 'failed'
  outputs?: unknown
}

/** Settles the command; the receipt is the only proof that a refused launch started nothing. */
async function stopSessionCommand(
  sandbox: E2BSandbox,
  processId: string,
  signal = AbortSignal.timeout(10_000)
): Promise<SessionCommandReceipt> {
  signal.throwIfAborted()
  const result = await sandbox.commands.run(sessionProcessStopCommand(processId), {
    user: 'root',
    background: false,
    timeoutMs: 5_000,
    signal,
  })
  const receipt: unknown = JSON.parse(result.stdout)
  if (result.exitCode !== 0 || !isRecordLike(receipt) || receipt.settled !== true) {
    throw new Error('Sandbox command namespace exit is unconfirmed')
  }
  return {
    ...(receipt.cli === 'stale' || receipt.cli === 'failed' ? { cli: receipt.cli } : {}),
    ...(receipt.output === 'failed' ? { output: receipt.output } : {}),
    ...(receipt.outputs !== undefined ? { outputs: receipt.outputs } : {}),
  }
}

/** Recovers the exact recorded workbench; expiry is absence, while lookup failure stays unresolved. */
export async function stopE2BSessionProcess(
  process: SessionProcessIdentity,
  signal: AbortSignal
): Promise<void> {
  const apiKey = env.E2B_API_KEY
  if (!apiKey) throw new Error('E2B_API_KEY is required for sandbox command recovery')
  const { Sandbox, NotFoundError } = await import('@e2b/code-interpreter')
  const sandbox = await withSandboxSessionLock(process.sessionKey, signal, async (leaseSignal) => {
    const info = await Sandbox.getInfo(process.sandboxId, {
      apiKey,
      requestTimeoutMs: 5_000,
      signal: leaseSignal,
    }).catch((error: unknown) => {
      if (error instanceof NotFoundError) return null
      throw error
    })
    if (!info) return null
    leaseSignal.throwIfAborted()
    if (info.metadata[E2B_SESSION_METADATA_KEY] !== process.sessionKey) {
      throw new Error('Sandbox command recovery scope does not match its recorded workbench')
    }
    return await Sandbox.connect(process.sandboxId, {
      apiKey,
      timeoutMs: Math.max(30_000, info.endAt.getTime() - Date.now()),
      requestTimeoutMs: 5_000,
      signal: leaseSignal,
    }).catch((error: unknown) => {
      if (error instanceof NotFoundError) return null
      throw error
    })
  })
  /** Only reconnect/lease extension needs serialization; parallel commands stop independently. */
  if (sandbox) await stopSessionCommand(sandbox, process.id, signal)
}

/** Kills the exact recorded workbench, never another session's sandbox; absence is success. */
async function terminateE2BSessionSandbox(
  target: Pick<SessionProcessIdentity, 'sandboxId' | 'sessionKey'>,
  signal: AbortSignal
): Promise<void> {
  const apiKey = env.E2B_API_KEY
  if (!apiKey) throw new Error('E2B_API_KEY is required for sandbox command recovery')
  const { Sandbox, NotFoundError } = await import('@e2b/code-interpreter')
  const requestOptions = { apiKey, requestTimeoutMs: 5_000, signal }
  const info = await Sandbox.getInfo(target.sandboxId, requestOptions).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null
    throw error
  })
  if (!info) return
  if (info.metadata[E2B_SESSION_METADATA_KEY] !== target.sessionKey) {
    throw new Error('Sandbox recovery scope does not match its recorded workbench')
  }
  signal.throwIfAborted()
  await Sandbox.kill(target.sandboxId, requestOptions)
  if (sessionSandboxHints.get(target.sessionKey)?.sandboxId === target.sandboxId)
    sessionSandboxHints.delete(target.sessionKey)
}

/** Joins what the stream callbacks observed with the streams the SDK returned, without repeating either. */
function mergeObservedOutput(observed: string, returned: string): string {
  if (!observed) return returned
  if (!returned || observed.endsWith(returned)) return observed
  if (returned.startsWith(observed)) return returned
  return observed + returned
}

class E2BSandboxHandle implements SandboxHandle {
  private killed = false
  private killPromise: Promise<void> | null = null
  private sessionDeadlineAtMs?: number

  /**
   * @param providerLimitAtMs No later than E2B's continuous-runtime cap for this sandbox, which no
   *   timeout request can extend past.
   * @param sessionDeadlineAtMs Earliest time the provider can reap this session sandbox, as set
   *   by this handle's own create, connect, or timeout request and never past the cap. Session
   *   deadlines only ever move later — every update path extends and none shortens — so it stays
   *   a valid lower bound.
   */
  constructor(
    private readonly sandbox: E2BSandbox,
    private readonly language: CodeLanguage,
    private readonly providerLimitAtMs: number,
    private readonly sessionKey?: string,
    sessionDeadlineAtMs?: number
  ) {
    if (sessionDeadlineAtMs !== undefined) this.recordSessionDeadline(sessionDeadlineAtMs)
  }

  /** E2B clamps every timeout to the cap, so no granted lease reaches past it. */
  private recordSessionDeadline(atMs: number): void {
    this.sessionDeadlineAtMs = Math.min(atMs, this.providerLimitAtMs)
  }

  get sandboxId(): string {
    return this.sandbox.sandboxId
  }

  get verifiesCliAtLaunch(): boolean {
    return this.sessionKey !== undefined
  }

  get createsOutputDirectoryAtLaunch(): boolean {
    return this.sessionKey !== undefined
  }

  outlives(lifetimeMs: number, fromMs: number): boolean {
    return (
      this.sessionDeadlineAtMs !== undefined &&
      this.sessionDeadlineAtMs >= fromMs + e2bTimeoutMs(lifetimeMs)
    )
  }

  async extendLifetime(lifetimeMs: number): Promise<void> {
    const timeoutMs = e2bTimeoutMs(lifetimeMs)
    if (this.sessionKey !== undefined) {
      if (this.outlives(lifetimeMs, Date.now())) return
      /** Session callers serialize updates so a short job cannot shorten another job's lease. */
      const info = await this.sandbox.getInfo()
      if (info.endAt.getTime() >= Date.now() + timeoutMs) return
    }
    const requestedAtMs = Date.now()
    await this.sandbox.setTimeout(timeoutMs)
    if (this.sessionKey !== undefined) this.recordSessionDeadline(requestedAtMs + timeoutMs)
  }

  async runCode(code: string, options: CodeRunOptions): Promise<SandboxCodeResult> {
    return runCodeAsProcess(
      {
        writeFile: async (path, content) => {
          await this.sandbox.files.write(path, content)
        },
        removeFile: async (path) => {
          await this.sandbox.files.remove(path)
        },
        run: (command, runOptions) => this.runCommandInternal(command, runOptions, 'code'),
      },
      this.language,
      code,
      options,
      {
        name: 'E2BProviderLimitError',
        value: E2B_PROVIDER_LIMIT_ERROR,
        traceback: E2B_PROVIDER_LIMIT_ERROR,
      }
    )
  }

  async runCommand(command: string, options: RunCommandOptions): Promise<SandboxCommandResult> {
    return this.runCommandInternal(command, options, 'command')
  }

  async removeFile(path: string): Promise<void> {
    await this.sandbox.files.remove(path, { requestTimeoutMs: 5_000 })
  }

  private async runCommandInternal(
    command: string,
    options: RunCommandOptions,
    operation: 'code' | 'command'
  ): Promise<SandboxCommandResult> {
    let receipt: SessionCommandReceipt | undefined
    const outcome = await this.runOwnedCommand(command, options, operation, (settled) => {
      receipt = settled
    }).then(
      (result) => ({ result }),
      (error: unknown) => ({ error })
    )
    if (receipt?.cli === 'stale') throw new SessionCliStaleError()
    if (receipt?.cli === 'failed') throw new SessionCliVerificationError()
    if (receipt?.output === 'failed')
      throw new Error('Failed to create the sandbox output directory')
    if ('error' in outcome) throw outcome.error
    const outputListing =
      options.outputDirectory && parseOutputListing(options.outputDirectory, receipt?.outputs)
    return outputListing ? { ...outcome.result, outputListing } : outcome.result
  }

  private async runOwnedCommand(
    command: string,
    options: RunCommandOptions,
    operation: 'code' | 'command',
    onReceipt: (receipt: SessionCommandReceipt) => void
  ): Promise<SandboxCommandResult> {
    // The launcher creates the directory as the command's user; a root command would leave it
    // root-owned, where the provider's file API, reading as the ordinary user, may not reach it.
    if (options.outputDirectory && (this.sessionKey === undefined || options.rootUser)) {
      throw new Error('Only an ordinary-user session command creates its output directory')
    }
    if (this.sessionKey !== undefined) options.signal?.throwIfAborted()
    let commandDeadlineAtMs: number | undefined
    const outputBudget = new SandboxProcessOutputBudget(
      options.maxOutputBytes ?? MAX_SANDBOX_PROCESS_OUTPUT_BYTES
    )
    /**
     * E2B's SDK accumulates every callback-delivered chunk in its own result strings, so all streams
     * must share the process budget even when Sim's caller consumes them incrementally. The callback
     * still receives each chunk that fits. Session workbenches stop only the offending process;
     * execution-owned sandboxes retain their whole-sandbox teardown policy.
     */
    const retainStdout = options.onStdout === undefined
    const retainStderr = options.onStderr === undefined
    let observedStdout = ''
    let observedStderr = ''
    const processId = this.sessionKey !== undefined ? generateId() : undefined
    let processRecorded = false
    let stopping: Promise<SessionCommandReceipt> | undefined
    const stopCommand = (): Promise<SessionCommandReceipt | undefined> => {
      if (!processId || !processRecorded) return Promise.resolve(undefined)
      stopping ??= stopSessionCommand(this.sandbox, processId).catch((error: unknown) => {
        logger.warn('Failed to stop sandbox process', {
          sandboxId: this.sandboxId,
          processId,
          error: getErrorMessage(error),
        })
        throw error
      })
      return stopping
    }
    const onAbort = () => {
      /** The operation's finally joins this request and propagates failure. */
      void stopCommand().catch(() => {})
    }
    if (this.sessionKey !== undefined) {
      options.signal?.addEventListener('abort', onAbort, { once: true })
    }
    const guardOutput = (
      value: string,
      append: (chunk: string) => void,
      callback?: (chunk: string) => void
    ) => {
      try {
        outputBudget.add(value)
      } catch (error) {
        if (this.sessionKey !== undefined) void stopCommand().catch(() => {})
        else void this.kill().catch(() => {})
        throw error
      }
      append(value)
      callback?.(value)
    }
    try {
      if (processId && this.sessionKey !== undefined) {
        await recordSandboxProcess({
          id: processId,
          sandboxId: this.sandboxId,
          sessionKey: this.sessionKey,
        })
        processRecorded = true
        options.signal?.throwIfAborted()
      }
      const prepared = preserveLoginShellPath(command, options.envs, E2B_COMMAND_PATH_ALIAS_PREFIX)
      const processOptions = {
        ...(prepared.envs ? { envs: prepared.envs } : {}),
        timeoutMs: e2bTimeoutMs(options.timeoutMs),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(processId || options.rootUser ? { user: 'root' as const } : {}),
      }
      let started: Awaited<ReturnType<E2BSandbox['commands']['run']>>
      try {
        /** E2B starts the process timeout at dispatch, after the ownership write above. */
        commandDeadlineAtMs = Date.now() + processOptions.timeoutMs
        started = await this.sandbox.commands.run(
          processId
            ? sessionProcessCommand(
                processId,
                prepared.command,
                options.rootUser,
                options.verifyCli,
                options.outputDirectory
              )
            : prepared.command,
          {
            ...processOptions,
            background: true,
            onStdout: (chunk: string) =>
              guardOutput(
                chunk,
                (value) => {
                  observedStdout += value
                },
                options.onStdout
              ),
            onStderr: (chunk: string) =>
              guardOutput(
                chunk,
                (value) => {
                  observedStderr += value
                },
                options.onStderr
              ),
          }
        )
      } catch (error) {
        if (options.signal?.aborted || isE2BExecutionTimeout(error)) throw error
        const failure = error as { stdout?: string; stderr?: string; exitCode?: number }
        if (
          failure.stdout !== undefined ||
          failure.stderr !== undefined ||
          failure.exitCode !== undefined
        ) {
          throw error
        }
        throwIfLaunchIndeterminate('E2B', error, options.atMostOnce)
        throw error
      }

      if (this.sessionKey !== undefined) {
        options.signal?.throwIfAborted()
        if (outputBudget.error) throw outputBudget.error
      }
      let result
      if ('wait' in started && typeof started.wait === 'function') {
        try {
          result = await started.wait()
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string; exitCode?: number }
          const isTerminalFailure =
            failure.stdout !== undefined ||
            failure.stderr !== undefined ||
            failure.exitCode !== undefined ||
            isE2BExecutionTimeout(error)
          if (options.signal?.aborted || outputBudget.error || isTerminalFailure) throw error
          if (options.atMostOnce && this.sessionKey === undefined) {
            throw new SandboxLaunchIndeterminateError('E2B', { cause: error })
          }

          logger.warn('E2B command event stream disconnected; reconnecting to the same process', {
            sandboxId: this.sandboxId,
            pid: started.pid,
          })
          const recovered = await this.sandbox.commands.connect(started.pid, {
            ...processOptions,
            onStdout: (chunk: string) =>
              guardOutput(
                chunk,
                (value) => {
                  observedStdout += value
                },
                options.onStdout
              ),
            onStderr: (chunk: string) =>
              guardOutput(
                chunk,
                (value) => {
                  observedStderr += value
                },
                options.onStderr
              ),
          })
          result = await recovered.wait()
        }
      } else {
        // Older test doubles return the synchronous result shape. Production E2B always returns a
        // process handle because `background: true` is fixed above.
        result = started
      }
      const stdout = mergeObservedOutput(observedStdout, result.stdout ?? '')
      const stderr = mergeObservedOutput(observedStderr, result.stderr ?? '')
      assertSandboxProcessOutputWithinLimit([stdout, stderr], options.maxOutputBytes)
      return {
        stdout: retainStdout ? stdout : tailStreamedSandboxOutput(stdout),
        stderr: retainStderr ? stderr : tailStreamedSandboxOutput(stderr),
        exitCode: result.exitCode ?? 1,
      }
    } catch (error) {
      if (outputBudget.error) throw outputBudget.error
      if (isSandboxOutputLimitError(error)) throw error
      if (isNonRetryableExecutionError(error)) throw error
      if (
        reachedE2BProviderLimit(error, this.providerLimitAtMs, commandDeadlineAtMs, options.signal)
      ) {
        recordSandboxProviderLimit({ provider: 'e2b', operation })
        return providerLimitCommandResult(E2B_PROVIDER_LIMIT_ERROR)
      }
      // A short workbench run hands the command its whole budget, so the caller's deadline can
      // stop it before E2B's own timeout replies; a Stop stays a cancellation.
      const timedOut =
        isE2BExecutionTimeout(error) ||
        (this.sessionKey !== undefined && isTimeoutAbortReason(options.signal?.reason))
      // The SDK throws on non-zero exit; callers want the streams, not a throw.
      const failure = error as {
        stdout?: string
        stderr?: string
        message?: string
        exitCode?: number
      }
      if (
        operation === 'code' &&
        failure.stdout === undefined &&
        failure.stderr === undefined &&
        failure.exitCode === undefined &&
        !timedOut
      ) {
        throw error
      }
      assertSandboxProcessOutputWithinLimit(
        [failure.stdout, failure.stderr, failure.message],
        options.maxOutputBytes
      )
      const tailIfStreamed = (value: string | undefined, retain: boolean) =>
        retain || value === undefined ? value : tailStreamedSandboxOutput(value)
      if (timedOut) {
        // The SDK's timeout error carries no streams; the callbacks observed the run's output.
        const stdout = mergeObservedOutput(observedStdout, failure.stdout ?? '')
        const stderr = mergeObservedOutput(observedStderr, failure.stderr ?? '')
        return timedOutCommandResult(
          {
            stdout: retainStdout ? stdout : tailStreamedSandboxOutput(stdout),
            stderr: retainStderr ? stderr : tailStreamedSandboxOutput(stderr),
          },
          options.timeoutMs
        )
      }
      const failureStdout = tailIfStreamed(failure.stdout, retainStdout)
      const failureStderr = tailIfStreamed(failure.stderr, retainStderr)
      return {
        stdout: failureStdout ?? '',
        stderr: failureStderr ?? failure.message ?? getErrorMessage(error),
        exitCode: failure.exitCode ?? 1,
      }
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      /** The named SDK process can exit before its namespace; only the kernel receipt settles it. */
      if (processId && processRecorded) {
        const receipt = await settleClaimedSandboxProcess(processId, stopCommand)
        if (receipt) onReceipt(receipt)
      }
    }
  }

  readFile(path: string): Promise<string> {
    return this.readFileWithLimit(path, {
      maxBytes: MAX_SANDBOX_OUTPUT_BYTES,
      encoding: 'utf8',
    }).then(({ content }) => content)
  }

  async getFileSize(path: string): Promise<number> {
    const info = await this.sandbox.files.getInfo(path)
    if (info.type !== 'file') throw new SandboxOutputFileError(path)
    return info.size
  }

  async readFileStream(
    path: string,
    options: { signal: AbortSignal }
  ): Promise<ReadableStream<Uint8Array>> {
    options.signal.throwIfAborted()
    return this.sandbox.files.read(path, {
      format: 'stream',
      signal: options.signal,
      streamIdleTimeoutMs: 120_000,
    })
  }

  async readFileWithLimit(
    path: string,
    options: { maxBytes: number; encoding: 'utf8' | 'base64'; signal?: AbortSignal }
  ): Promise<{ content: string; byteLength: number }> {
    const size = await this.getFileSize(path)
    if (size > options.maxBytes) {
      throw new SandboxOutputLimitError(size, options.maxBytes)
    }

    const stream = await this.sandbox.files.read(path, {
      format: 'stream',
      signal: options.signal,
      streamIdleTimeoutMs: 120_000,
    })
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
    await this.sandbox.files.write(path, content as string)
  }

  async writeFileStream(
    path: string,
    content: ReadableStream<Uint8Array>,
    options: { signal: AbortSignal }
  ): Promise<void> {
    options.signal.throwIfAborted()
    const info = await this.sandbox.getInfo({ signal: options.signal })
    options.signal.throwIfAborted()
    /** Older envd silently makes a full in-memory Blob even when octet-stream is requested. */
    const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(info.envdVersion)
    if (
      !version ||
      (Number(version[1]) === 0 &&
        (Number(version[2]) < 5 || (Number(version[2]) === 5 && Number(version[3]) < 7)))
    ) {
      throw new Error('Workbench file streaming requires an E2B template with envd 0.5.7 or later')
    }
    await this.sandbox.files.write(path, content, {
      signal: options.signal,
      useOctetStream: true,
    })
    options.signal.throwIfAborted()
  }

  async listFiles(path: string, options?: { depth?: number }): Promise<SandboxDirectoryEntry[]> {
    const entries = await this.sandbox.files.list(path, {
      ...(options?.depth !== undefined ? { depth: options.depth } : {}),
    })

    const files: SandboxDirectoryEntry[] = []
    for (const entry of entries) {
      if (entry.type !== 'file' && entry.type !== 'dir') continue
      const resolved = resolveSandboxDirectoryEntryPath(path, entry.path)
      if (!resolved) continue
      files.push({
        ...resolved,
        kind: entry.type === 'dir' ? 'directory' : 'file',
        size: entry.size,
      })
    }
    return files
  }

  async kill(): Promise<void> {
    if (this.killed) return
    if (!this.killPromise) {
      this.killPromise = this.sandbox
        .kill()
        .then(() => {
          this.killed = true
        })
        .finally(() => {
          if (!this.killed) this.killPromise = null
        })
    }
    await this.killPromise
  }
}

/**
 * Composes the dependency layer over the dedicated Function template. `fromTemplate`
 * means each build stacks only the new layer and inherits everything else, which
 * is what makes a template per workspace sandbox cheap.
 *
 * Dependencies reach the installer as individually quoted argv entries. The SDK
 * renders `pipInstall`/`npmInstall` by joining packages with spaces into one
 * shell string, so an unquoted `django>=5.0` would redirect stdout into a file
 * named `=5.0` and silently install an unpinned Django — hence
 * {@link quoteDependency} and the hand-composed `runCmd`.
 */
function composeDependencyTemplate(
  spec: SandboxSpec,
  template: TemplateFactory,
  baseTemplate: string
) {
  const packages = spec.dependencies.map(quoteDependency).join(' ')
  const recipes = sandboxCliToolRecipes(spec.cliTools ?? [])
  const systemPackages = spec.systemPackages ?? []
  let composed = template().fromTemplate(baseTemplate)

  if (systemPackages.length > 0) {
    composed = composed.runCmd(systemPackageInstallCommand(systemPackages), { user: 'root' })
  }
  for (const recipe of recipes) {
    composed = composed.runCmd(recipe.installCommand, { user: 'root' })
    composed = composed.runCmd(recipe.cleanupCommand, { user: 'root' })
  }
  if (recipes.length > 0) {
    composed = composed.setEnvs(sandboxCliEnvironment(spec.cliTools ?? []))
    for (const recipe of recipes) {
      composed = composed.runCmd(sandboxCliVerificationCommand(recipe, spec.cliTools), {
        user: 'root',
      })
    }
  }

  if (spec.language === CodeLanguage.Python) {
    return packages
      ? composed.runCmd(`pip install --no-input --disable-pip-version-check ${packages}`, {
          user: 'root',
        })
      : composed
  }

  // Unlike pip, an npm install is not automatically importable — Node resolves
  // from NODE_PATH or the install location. Installing into a fixed prefix and
  // baking NODE_PATH is what makes `require`/`import` find these packages.
  composed = composed.setEnvs({
    ...(recipes.length > 0 ? sandboxCliEnvironment(spec.cliTools ?? []) : {}),
    NODE_PATH: SIM_NODE_MODULES_DIR,
  })
  return packages
    ? composed
        .makeDir(SIM_DEPS_DIR, { user: 'root' })
        .runCmd(
          `npm install --prefix ${SIM_DEPS_DIR} --no-audit --no-fund --omit=dev ${packages}`,
          { user: 'root' }
        )
    : composed
}

const e2bImages: SandboxImageBuilder = {
  rendererRevision: E2B_SANDBOX_MATERIALIZER_REVISION,

  materialization(specHash: string): SandboxImageMaterialization {
    return currentMaterialization(specHash)
  },

  imageRefGeneration(imageRef: string): number | undefined {
    return sandboxImageGeneration(imageRef)
  },

  async startBuild(
    spec: SandboxSpec,
    specHash: string,
    materialization: SandboxImageMaterialization
  ): Promise<SandboxImageBuild> {
    const apiKey = env.E2B_API_KEY
    if (!apiKey) {
      throw new Error('E2B_API_KEY is required to build a sandbox image')
    }
    if (materialization.rendererRevision !== E2B_SANDBOX_MATERIALIZER_REVISION) {
      throw new Error(
        'Sandbox image materialization payload uses an incompatible renderer revision'
      )
    }
    if (!Number.isSafeInteger(materialization.generation) || materialization.generation <= 0) {
      throw new Error('Sandbox image materialization payload has an invalid generation')
    }
    if (!isImmutableE2BTemplateRef(materialization.baseImageRef)) {
      throw new Error(`Sandbox image materialization base ${IMMUTABLE_E2B_TEMPLATE_REF_ERROR}`)
    }
    const imageName = sandboxImageName(
      specHash,
      materialization.baseImageRef,
      materialization.generation
    )
    if (`${imageName}:` !== materialization.imageRefPrefix) {
      throw new Error('Sandbox image materialization payload does not match its immutable base')
    }

    const { Template } = await import('@e2b/code-interpreter')
    const template = composeDependencyTemplate(spec, Template, materialization.baseImageRef)
    const build = await Template.buildInBackground(template, imageName, {
      apiKey,
      cpuCount: FUNCTION_SANDBOX_CPU_COUNT,
      memoryMB: FUNCTION_SANDBOX_MEMORY_MB,
    })
    const imageRef = immutableE2BTemplateRef(imageName, build.buildId)

    logger.info('Started E2B sandbox image build', {
      imageRef,
      buildId: build.buildId,
      language: spec.language,
      dependencyCount: spec.dependencies.length,
      cliToolCount: spec.cliTools?.length ?? 0,
      systemPackageCount: spec.systemPackages?.length ?? 0,
    })
    return { imageRef, buildId: build.buildId, providerImageId: build.templateId }
  },

  async getBuildStatus(
    build: SandboxImageBuild,
    spec: SandboxSpec
  ): Promise<SandboxImageBuildStatus> {
    const apiKey = env.E2B_API_KEY
    if (!apiKey) {
      throw new Error('E2B_API_KEY is required to poll a sandbox image build')
    }
    const { Template } = await import('@e2b/code-interpreter')
    const status = await Template.getBuildStatus(
      { templateId: build.providerImageId ?? build.imageRef, buildId: build.buildId },
      { apiKey }
    )

    const logs = status.logEntries.map((entry) => entry.message).join('\n')
    if (status.status === 'ready') return { status: 'ready' }
    if (status.status === 'error') {
      return {
        status: 'failed',
        error: classifyInstallOutput(spec.language, `${status.reason?.message ?? ''}\n${logs}`),
        logs: tailBuildLog(logs),
      }
    }
    return { status: 'building' }
  },

  /**
   * E2B maps a 404 from the control plane to `NotFoundError`, and the only resource
   * a create request names is the template — so a 404 there means the ref is gone.
   *
   * Its two subclasses are excluded because they describe other calls entirely: a
   * missing file inside a running sandbox, or a sandbox that has already exited.
   * Neither is reachable from a create. Everything else — auth, rate limit,
   * transport — is deliberately not a missing image, since rebuilding on those
   * would turn a provider outage into a build storm.
   */
  async isMissingImage(error: unknown): Promise<boolean> {
    const { FileNotFoundError, NotFoundError, SandboxNotFoundError } =
      await import('@e2b/code-interpreter')
    return (
      error instanceof NotFoundError &&
      !(error instanceof SandboxNotFoundError) &&
      !(error instanceof FileNotFoundError)
    )
  },

  /**
   * The SDK surfaces no template delete, so the retention sweep calls the REST
   * endpoint directly. A non-2xx throws so the caller leaves the registry row in
   * place and retries, rather than orphaning the remote template.
   */
  async deleteImage(build: SandboxImageBuild): Promise<void> {
    const apiKey = env.E2B_API_KEY
    if (!apiKey) {
      throw new Error('E2B_API_KEY is required to delete a sandbox image')
    }
    const templateId = build.providerImageId ?? build.imageRef
    const response = await fetch(`${e2bApiUrl()}/templates/${encodeURIComponent(templateId)}`, {
      method: 'DELETE',
      headers: { 'X-API-KEY': apiKey },
      // The retention sweep deletes sequentially; without this one hung
      // connection to the control plane stalls the whole cron handler.
      signal: AbortSignal.timeout(30_000),
    })
    // A template that is already gone is the state we wanted.
    if (!response.ok && response.status !== 404) {
      throw new Error(`E2B refused to delete template ${templateId} (${response.status})`)
    }
  },
}

export const e2bProvider: SandboxProvider = {
  id: 'e2b',
  dependencyStrategy: 'prebuilt',
  images: e2bImages,
  resolveLifetimeMs: resolveE2BSandboxLifetimeMs,
  async create(kind: SandboxKind, options?: CreateSandboxOptions): Promise<SandboxHandle> {
    const apiKey = env.E2B_API_KEY
    if (!apiKey) {
      throw new Error('E2B_API_KEY is required when E2B is enabled')
    }
    const templateName = templateFor(kind, options?.imageRef)
    logger.info('Creating E2B sandbox', { kind, template: templateName })

    // E2B reaps a sandbox after `timeoutMs` (default five minutes). Omitted
    // unless a caller asked for a lifetime, so the short-lived code/doc/shell
    // kinds keep the SDK default.
    //
    // Tested against `undefined` rather than truthiness: a caller that derives
    // the lifetime from an execution deadline can legitimately arrive at zero,
    // and treating that as "unset" would hand an expired run the five-minute
    // default — longer than the lifetime it asked for, which is the opposite of
    // what it requested.
    const effectiveLifetimeMs =
      options?.lifetimeMs !== undefined
        ? resolveE2BSandboxLifetimeMs(options.lifetimeMs)
        : undefined
    const createOptions = {
      apiKey,
      // The SDK retries a create that hit a gateway error; the key lets E2B return the sandbox
      // the first attempt already started instead of starting a second one.
      idempotencyKey: generateId(),
      ...(effectiveLifetimeMs !== undefined ? { timeoutMs: effectiveLifetimeMs } : {}),
      ...(options?.sessionKey
        ? {
            metadata: {
              [E2B_SESSION_METADATA_KEY]: options.sessionKey,
              [E2B_SESSION_OWNERSHIP_KEY]: E2B_SESSION_OWNERSHIP_VERSION,
            },
            // An idle workbench pauses instead of dying. Only a locked reconnect may resume it,
            // which is what lets the retention sweep kill it safely.
            lifecycle: { onTimeout: 'pause' as const, autoResume: false },
          }
        : {}),
    }

    const { Sandbox } = await import('@e2b/code-interpreter')
    const lifetimeStartedAtMs = Date.now()
    options?.onProviderRequestStarted?.(lifetimeStartedAtMs)
    const sandbox = await Sandbox.create(templateName, createOptions)

    return new E2BSandboxHandle(
      sandbox,
      options?.language ?? CodeLanguage.Python,
      lifetimeStartedAtMs + E2B_MAX_SANDBOX_LIFETIME_MS,
      options?.sessionKey,
      options?.sessionKey && effectiveLifetimeMs !== undefined
        ? lifetimeStartedAtMs + effectiveLifetimeMs
        : undefined
    )
  },

  async findSessionSandbox(
    key: string,
    options: { language?: CodeLanguage; lifetimeMs?: number }
  ): Promise<SandboxHandle | null> {
    const apiKey = env.E2B_API_KEY
    if (!apiKey) throw new Error('E2B_API_KEY is required when E2B is enabled')
    const { Sandbox } = await import('@e2b/code-interpreter')
    const language = options.language ?? CodeLanguage.Python
    const leaseMs = options.lifetimeMs === undefined ? 0 : e2bTimeoutMs(options.lifetimeMs)
    const hint = sessionSandboxHints.get(key)
    const hintedAtMs = Date.now()
    const hintedTimeoutMs = Math.max(5 * 60_000, leaseMs)
    // A lease that would reach the runtime cap needs the full lookup, which can reset the cap.
    if (hint && hintedAtMs + hintedTimeoutMs < hint.providerLimitAtMs) {
      try {
        // Connect only ever extends a running sandbox's deadline (E2B's connect API: "TTL is only
        // extended"), so the active deadline survives without reading it first.
        const sandbox = await Sandbox.connect(hint.sandboxId, {
          apiKey,
          timeoutMs: hintedTimeoutMs,
        })
        sessionSandboxHints.set(key, hint)
        return new E2BSandboxHandle(
          sandbox,
          language,
          // A resume restarts the cap later, so the recorded one stays a lower bound.
          hint.providerLimitAtMs,
          key,
          options.lifetimeMs === undefined ? undefined : hintedAtMs + hintedTimeoutMs
        )
      } catch (error) {
        sessionSandboxHints.delete(key)
        logger.info('Session workbench hint is stale; looking the workbench up', {
          sandboxId: hint.sandboxId,
          error: getErrorMessage(error),
        })
      }
    }
    const candidates = await listAllSandboxes(
      Sandbox.list({
        apiKey,
        query: { metadata: { [E2B_SESSION_METADATA_KEY]: key }, state: ['running', 'paused'] },
      })
    )
    if (candidates.length === 0) return null
    candidates.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
    const candidate = candidates[0]
    if (candidate.metadata[E2B_SESSION_OWNERSHIP_KEY] !== E2B_SESSION_OWNERSHIP_VERSION) {
      throw new Error(
        'This workbench predates durable execution ownership and requires recovery before reuse'
      )
    }
    let resuming = candidate.state === 'paused'
    // E2B silently clamps any timeout to its continuous-runtime cap. A pause plus resume restarts
    // that count with memory, files, and processes intact, where a new workbench would lose them.
    if (
      !resuming &&
      Date.now() + leaseMs > candidate.startedAt.getTime() + E2B_MAX_SANDBOX_LIFETIME_MS
    ) {
      try {
        await Sandbox.pause(candidate.sandboxId, { apiKey })
        resuming = true
      } catch (error) {
        logger.warn(
          'Failed to pause workbench to reset its runtime cap; reusing it until the cap',
          {
            sandboxId: candidate.sandboxId,
            error: getErrorMessage(error),
          }
        )
      }
    }
    // Connect also sets a timeout, including for running sandboxes. Preserve the active deadline,
    // and grant the requested lease in the same request instead of a later getInfo + setTimeout.
    const requestedAtMs = Date.now()
    const timeoutMs = Math.max(5 * 60_000, candidate.endAt.getTime() - requestedAtMs, leaseMs)
    const providerLimitAtMs =
      (resuming ? requestedAtMs : candidate.startedAt.getTime()) + E2B_MAX_SANDBOX_LIFETIME_MS
    const sandbox = await Sandbox.connect(candidate.sandboxId, { apiKey, timeoutMs })
    sessionSandboxHints.set(key, { sandboxId: candidate.sandboxId, providerLimitAtMs })
    return new E2BSandboxHandle(
      sandbox,
      language,
      providerLimitAtMs,
      key,
      options.lifetimeMs === undefined ? undefined : requestedAtMs + timeoutMs
    )
  },

  async listPausedSessionSandboxes(): Promise<PausedSessionSandbox[]> {
    const apiKey = env.E2B_API_KEY
    if (!apiKey) return []
    const { Sandbox } = await import('@e2b/code-interpreter')
    const paused = await listAllSandboxes(Sandbox.list({ apiKey, query: { state: ['paused'] } }))
    return paused.flatMap((info) => {
      const sessionKey = info.metadata[E2B_SESSION_METADATA_KEY]
      // A paused sandbox reports the moment it paused as its end.
      return sessionKey
        ? [{ sandboxId: info.sandboxId, sessionKey, pausedAtMs: info.endAt.getTime() }]
        : []
    })
  },

  async killPausedSessionSandbox(
    sandbox: PausedSessionSandbox,
    pausedBeforeMs: number
  ): Promise<boolean> {
    const apiKey = env.E2B_API_KEY
    if (!apiKey) throw new Error('E2B_API_KEY is required when E2B is enabled')
    const { Sandbox, NotFoundError } = await import('@e2b/code-interpreter')
    const requestOptions = { apiKey, requestTimeoutMs: 5_000 }
    // The list can trail a resume, so only the sandbox's own info decides.
    const info = await Sandbox.getInfo(sandbox.sandboxId, requestOptions).catch(
      (error: unknown) => {
        if (error instanceof NotFoundError) return null
        throw error
      }
    )
    if (
      !info ||
      info.state !== 'paused' ||
      info.metadata[E2B_SESSION_METADATA_KEY] !== sandbox.sessionKey ||
      info.endAt.getTime() > pausedBeforeMs
    ) {
      return false
    }
    if (sessionSandboxHints.get(sandbox.sessionKey)?.sandboxId === sandbox.sandboxId)
      sessionSandboxHints.delete(sandbox.sessionKey)
    return Sandbox.kill(sandbox.sandboxId, requestOptions)
  },
  stopSessionProcess: stopE2BSessionProcess,
  terminateSessionSandbox: terminateE2BSessionSandbox,
}
