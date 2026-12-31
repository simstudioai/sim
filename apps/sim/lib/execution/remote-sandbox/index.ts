import { posix } from 'node:path'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { priceSandboxUsage } from '@/lib/billing/sandbox-pricing'
import {
  createTimeoutAbortController,
  getRemainingExecutionMs,
  isTimeoutAbortReason,
} from '@/lib/core/execution-limits'
import { recordSandboxTeardownFailure } from '@/lib/core/execution-limits/metrics'
import { withinDeadline } from '@/lib/core/utils/deadline'
import { buildJavaScriptRuntimeBindingsSource } from '@/lib/execution/code-placeholders/javascript-runtime'
import { SANDBOX_SYSTEM_PATH } from '@/lib/execution/remote-sandbox/cli-tools.server'
import { describeProcessExit } from '@/lib/execution/remote-sandbox/code-failure'
import {
  type CreatedSandbox,
  createSandbox,
  createSelectedSandbox,
} from '@/lib/execution/remote-sandbox/create'
import { isBinarySandboxPath } from '@/lib/execution/remote-sandbox/encoding'
import { withSandboxFilePublication } from '@/lib/execution/remote-sandbox/file-publication'
import {
  prepareSandboxSessionAccess,
  reportUnsettledSandboxProcess,
  retainSandboxExecution,
  sandboxSessionInputProvenance,
} from '@/lib/execution/remote-sandbox/observer'
import {
  attachTrustedSandboxOutputCost,
  isSandboxOutputFileError,
  isSandboxOutputLimitError,
  isSandboxOutputNotExportableError,
  MAX_SANDBOX_OUTPUT_BYTES,
  MAX_SANDBOX_OUTPUT_FILES,
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  MAX_SANDBOX_URL_MOUNT_BYTES,
  SandboxOutputDepthError,
  SandboxOutputDirectoryMissingError,
  SandboxOutputFileCountError,
  SandboxOutputLimitError,
} from '@/lib/execution/remote-sandbox/output-limits'
import {
  SANDBOX_OUTPUT_DIR_MAX_DEPTH,
  SANDBOX_OUTPUT_DIR_SENTINEL,
} from '@/lib/execution/remote-sandbox/paths'
import {
  createSandboxPhaseTimer,
  type SandboxPhaseTimer,
} from '@/lib/execution/remote-sandbox/phase-timing'
import { resolvePiSandboxLifetimeMs } from '@/lib/execution/remote-sandbox/pi-lifetime'
import { resolveProvider } from '@/lib/execution/remote-sandbox/provider'
import {
  provisionRuntimeDependencies,
  type ResolvedSandbox,
  resolveWorkspaceSandbox,
  RUNTIME_INSTALL_TIMEOUT_MS,
} from '@/lib/execution/remote-sandbox/resolve'
import {
  ensureSessionSandbox,
  SESSION_SANDBOX_IDLE_MS,
} from '@/lib/execution/remote-sandbox/session'
import {
  ensureSessionCli,
  SessionCliStaleError,
  sessionCliVerification,
  sessionCommandPath,
} from '@/lib/execution/remote-sandbox/session-cli'
import {
  readSessionSecretProvenance,
  recordSessionFileInput,
} from '@/lib/execution/remote-sandbox/session-file-provenance'
import { withSandboxSessionLock } from '@/lib/execution/remote-sandbox/session-lock'
import {
  SandboxExecutionTimeoutError,
  sandboxTimeoutProgress,
} from '@/lib/execution/remote-sandbox/timeout'
import type {
  CreateSandboxOptions,
  SandboxCodeResult,
  SandboxCollectedFile,
  SandboxCommandResult,
  SandboxCostSink,
  SandboxDirectoryEntry,
  SandboxExecutionCost,
  SandboxExecutionRequest,
  SandboxExecutionResult,
  SandboxFile,
  SandboxHandle,
  SandboxKind,
  SandboxPrivateInput,
  SandboxProviderId,
  SandboxSessionRequest,
  SandboxShellExecutionRequest,
  SessionCliVerification,
} from '@/lib/execution/remote-sandbox/types'

export type {
  SandboxCostSink,
  SandboxExecutionRequest,
  SandboxExecutionResult,
  SandboxFile,
  SandboxShellExecutionRequest,
} from '@/lib/execution/remote-sandbox/types'

const logger = createLogger('RemoteSandbox')

interface SandboxLease {
  created: CreatedSandbox
  /** Set when this execution runs in a session sandbox; absent for one-shot. */
  session?: 'created' | 'reused'
  /** One-shot: kills the sandbox. Session: refreshes its idle deadline. */
  release(): Promise<void>
}

/**
 * Acquires the sandbox an execution runs in: reconnects to the caller's live
 * session sandbox, creates and bootstraps a fresh one under the session tag, or
 * falls back to the classic one-shot create.
 *
 * A session lease never binds the abort signal to teardown — cancelling one
 * execution must not destroy state the next turn builds on — and is never
 * metered as workspace compute: the Mothership tool bills each call's execution
 * time, while the idle time between calls is server-owned. Providers without
 * session support degrade to one-shot.
 */
async function leaseSandbox(
  kind: SandboxKind,
  options: CreateSandboxOptions,
  selected: ResolvedSandbox | null,
  signal: AbortSignal,
  meterUsage: boolean | undefined,
  session: SandboxSessionRequest | undefined,
  phases: SandboxPhaseTimer
): Promise<SandboxLease> {
  const provider = resolveProvider()
  const sessionCapable = Boolean(session && !meterUsage && provider.findSessionSandbox)

  if (session && sessionCapable) {
    const endAccess = phases.start('access')
    await prepareSandboxSessionAccess(session.key, signal)
    endAccess()
    return withSandboxSessionLock(session.key, signal, async (leaseSignal) => {
      const { created, status } = await ensureSessionSandbox({
        provider,
        kind,
        options,
        selected,
        session,
        signal: leaseSignal,
        bootstrapTimeoutMs: remainingSandboxBudgetMs(signal),
        phases,
      })
      return {
        created,
        session: status,
        release: async () => {
          // A deadline that already covers the idle window needs no serialized update.
          if (created.sandbox.outlives?.(SESSION_SANDBOX_IDLE_MS, Date.now())) return
          // Cleanup failure cannot relabel a completed mutation as a failed execution.
          try {
            await withSandboxSessionLock(session.key, AbortSignal.timeout(30_000), async () => {
              await created.sandbox.extendLifetime?.(SESSION_SANDBOX_IDLE_MS)
            })
          } catch (error) {
            logger.warn('Failed to refresh session sandbox lifetime', {
              sandboxId: created.sandbox.sandboxId,
              error: getErrorMessage(error),
            })
          }
        },
      }
    })
  }

  const created = await createSelectedSandbox(kind, options, selected, signal, meterUsage)
  const abortBinding = bindSandboxAbort(created.sandbox, created.providerId, signal)
  return {
    created,
    release: async () => {
      abortBinding.detach()
      await abortBinding.cleanup()
    },
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error ? signal.reason : new Error('Execution cancelled')
}

/** Throws for a cancellation; the run's own deadline passes so a timed-out run can report. */
function throwIfCancelled(signal: AbortSignal): void {
  if (!isTimeoutAbortReason(signal.reason)) throwIfAborted(signal)
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('Execution cancelled', 'AbortError')
}

/** Returns the time left on the sandbox's one wall-clock budget. */
function remainingSandboxBudgetMs(signal: AbortSignal): number {
  throwIfAborted(signal)
  const remainingMs = getRemainingExecutionMs(signal)
  if (remainingMs === undefined || remainingMs <= 0) {
    throw new DOMException('timeout', 'AbortError')
  }
  return Math.max(1, remainingMs)
}

/**
 * Rejects promptly when a sandbox budget expires even if the provider operation
 * currently in flight does not accept an AbortSignal. The operation remains
 * observed, and the lifecycle's abort binding tears down any sandbox it creates.
 */
function raceSandboxAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal))

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort)
      reject(abortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Attaches the phase breakdown to whichever result the execution returns, after its release. */
async function withPhaseTimings(
  execute: (phases: SandboxPhaseTimer) => Promise<SandboxExecutionResult>
): Promise<SandboxExecutionResult> {
  const phases = createSandboxPhaseTimer()
  const result = await execute(phases)
  result.phaseMs = phases.timings
  return result
}

async function withSandboxExecutionBudget<T>(
  timeoutMs: number,
  parentSignal: AbortSignal | undefined,
  joinOnAbort: boolean,
  execute: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new DOMException('timeout', 'AbortError')
  }

  const controller = createTimeoutAbortController(timeoutMs, parentSignal)
  try {
    throwIfAborted(controller.signal)
    const execution = execute(controller.signal)
    retainSandboxExecution(execution)
    /** The chat may close promptly, but a shared workbench operation owns its process through cancellation. */
    return await (joinOnAbort ? execution : raceSandboxAbort(execution, controller.signal))
  } finally {
    controller.cleanup()
  }
}

/**
 * Launches a session command that verifies the deployment CLI as it starts. A launch that found
 * the CLI changed started nothing, so the CLI is repaired under the session lock and the command
 * launched once more; a second refusal means something keeps changing it, and the call fails.
 */
async function launchWithVerifiedCli<T>(
  sandbox: SandboxHandle,
  lease: SandboxLease,
  session: SandboxSessionRequest | undefined,
  signal: AbortSignal,
  phases: SandboxPhaseTimer,
  launch: (verifyCli: SessionCliVerification | undefined) => Promise<T>
): Promise<T> {
  const cli = lease.session && sandbox.verifiesCliAtLaunch ? session?.cli : undefined
  if (!session || !cli) return launch(undefined)
  const verifyCli = sessionCliVerification(cli)
  try {
    return await launch(verifyCli)
  } catch (error) {
    if (!(error instanceof SessionCliStaleError)) throw error
  }
  const endCli = phases.start('cli')
  await withSandboxSessionLock(session.key, signal, (lockSignal) =>
    ensureSessionCli(sandbox, cli, lockSignal, remainingSandboxBudgetMs(signal))
  )
  endCli()
  try {
    return await launch(verifyCli)
  } catch (error) {
    if (error instanceof SessionCliStaleError) {
      throw new Error('Workbench CLI installation could not be verified')
    }
    throw error
  }
}

function throwIfSandboxTimedOut(result: { timedOut?: boolean }): void {
  if (result.timedOut) throw new DOMException('timeout', 'AbortError')
}

/**
 * The level a failed run logs at: `error` for the sandbox's own faults (a provider limit, SIGKILL's
 * 137, usually out of memory, or a provider's -1), `warn` for user code that exited non-zero.
 */
function failedRunLogLevel(result: {
  exitCode?: number
  providerFailure?: 'provider_limit'
}): 'error' | 'warn' {
  return result.providerFailure || result.exitCode === 137 || result.exitCode === -1
    ? 'error'
    : 'warn'
}

/** Bounds the output-directory listing a timeout report adds; a slow listing reports no files. */
const TIMED_OUT_OUTPUT_LISTING_MS = 3_000

/**
 * A workbench run stopped by its own timeout reports what it produced, because the workbench and
 * its files outlive the call and the next call can resume from them. A one-shot sandbox is torn
 * down with everything in it, so it keeps the plain timeout.
 */
async function throwIfRunTimedOut(
  result: { timedOut?: boolean },
  streams: Array<string | undefined>,
  run: {
    sandbox: SandboxHandle
    lease: SandboxLease
    outputSandboxDir: string | undefined
    timeoutMs: number
    signal: AbortSignal
  }
): Promise<void> {
  if (!result.timedOut) return
  throwIfCancelled(run.signal)
  if (!run.lease.session) throw new DOMException('timeout', 'AbortError')
  const { outputSandboxDir, sandbox } = run
  // Half of what the call has left, so the report lands before the call's deadline.
  const listingMs = Math.min(
    TIMED_OUT_OUTPUT_LISTING_MS,
    (getRemainingExecutionMs(run.signal) ?? Number.POSITIVE_INFINITY) / 2
  )
  // withinDeadline refuses an aborted signal, so a run its own deadline stopped lists no files.
  const listed = outputSandboxDir
    ? await withinDeadline(
        () => sandbox.listFiles(outputSandboxDir, { depth: SANDBOX_OUTPUT_DIR_MAX_DEPTH }),
        Date.now() + listingMs,
        run.signal
      ).catch(() => [])
    : []
  // A cancellation that arrives while listing stays a cancellation.
  throwIfCancelled(run.signal)
  throw new SandboxExecutionTimeoutError(sandboxTimeoutProgress(streams, run.timeoutMs, listed))
}

function bindSandboxAbort(
  sandbox: SandboxHandle,
  provider: SandboxProviderId,
  signal?: AbortSignal
) {
  let killed = false
  let killPromise: Promise<void> | null = null
  const kill = (reason: 'cleanup' | 'cancellation' | 'timeout'): Promise<void> => {
    if (killed) return Promise.resolve()
    if (!killPromise) {
      killPromise = sandbox
        .kill()
        .then(() => {
          killed = true
        })
        .catch((error) => {
          recordSandboxTeardownFailure({ provider, reason })
          logger.warn('Failed to tear down sandbox', {
            provider,
            sandboxId: sandbox.sandboxId,
            reason,
            error: getErrorMessage(error),
          })
          throw error
        })
        .finally(() => {
          if (!killed) killPromise = null
        })
    }
    return killPromise
  }
  const onAbort = () => {
    void kill(isTimeoutAbortReason(signal?.reason) ? 'timeout' : 'cancellation').catch(() => {})
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()
  return {
    cleanup: async () => {
      try {
        await kill('cleanup')
      } catch {
        await kill('cleanup').catch(() => reportUnsettledSandboxProcess())
      }
    },
    detach: () => signal?.removeEventListener('abort', onAbort),
  }
}

function calculateSandboxCost(
  created: CreatedSandbox,
  cleanupStartedAtMs: number
): SandboxExecutionCost | undefined {
  if (!created.pricing || created.effectiveLifetimeMs === undefined) return undefined
  const usage = priceSandboxUsage(
    created.pricing,
    cleanupStartedAtMs - created.startedAtMs,
    created.effectiveLifetimeMs
  )
  return { input: 0, output: 0, total: usage.billedCost, raw: usage.rawCost }
}

/**
 * Fetches one URL mount inside the sandbox, bounded by MAX_BYTES.
 *
 * Three mechanisms, because no one of them is sufficient on its own.
 * `--max-filesize` refuses an oversized object before a byte moves, but only when
 * the response declares a Content-Length — a chunked or length-less reply walks
 * straight past it. `head -c` therefore caps what can ever reach the disk at one
 * byte over the limit, so a mis-declared object cannot fill the sandbox while we
 * wait to notice. The final size check is what turns that truncated file into a
 * refusal rather than a silently corrupted mount.
 *
 * curl's exit status travels through a file because its status is lost in a
 * pipeline, and losing it would let a 403 on an expired URL look like a
 * successful empty download. The size check is consulted first: when `head`
 * closes the pipe early curl dies of EPIPE, and "over the limit" is the useful
 * message there, not the write error it provokes.
 *
 * MAX_BYTES, URL, DST, and DIR all arrive as environment variables, never
 * interpolated, so a presigned query string cannot break out of the command.
 */
const FETCH_URL_MOUNT_COMMAND = [
  'set -e',
  '[ -n "$DIR" ] && mkdir -p "$DIR"',
  'STATUS_FILE=$(mktemp)',
  'STATUS=0',
  '{ curl -fsS --retry 3 --retry-connrefused --max-time 300 --max-filesize "$MAX_BYTES" "$URL" || STATUS=$?; echo "$STATUS" > "$STATUS_FILE"; } | head -c "$(( MAX_BYTES + 1 ))" > "$DST"',
  'STATUS=$(cat "$STATUS_FILE")',
  'rm -f "$STATUS_FILE"',
  'SIZE=$(wc -c < "$DST")',
  'if [ "$SIZE" -gt "$MAX_BYTES" ]; then rm -f "$DST"; echo "mounted file exceeds the $MAX_BYTES byte limit" >&2; exit 1; fi',
  'if [ "$STATUS" -ne 0 ]; then rm -f "$DST"; echo "curl exited $STATUS" >&2; exit 1; fi',
].join('\n')

/**
 * Materializes sandbox input files before user code runs. `content` entries are written inline;
 * `url` entries are fetched from inside the sandbox via `curl` — their bytes never pass through the
 * web process, so the mount size is bounded by sandbox disk, not web heap. The URL and paths are
 * passed as env vars (never interpolated into the shell) so a presigned query string can't break or
 * inject. A failed fetch throws so user code never runs against a missing mount.
 */
async function writeSandboxInputs(
  sandbox: SandboxHandle,
  files: SandboxFile[] | undefined,
  opts: { rootUser?: boolean; signal: AbortSignal; persistent: boolean }
): Promise<void> {
  if (!files?.length) return
  const fetchedByUrl: string[] = []
  const writtenInline: string[] = []
  for (const file of files) {
    const materialize = async (path: string): Promise<void> => {
      if (file.type === 'url') {
        const dir = posix.dirname(path)
        let result: SandboxCommandResult
        try {
          result = await sandbox.runCommand(FETCH_URL_MOUNT_COMMAND, {
            envs: {
              URL: file.url,
              DST: path,
              DIR: dir,
              // Clamped, not just defaulted: `sandboxFiles` reaches this layer from
              // the request body, so a declared ceiling is a caller's number. It may
              // lower the limit for its own mount but never raise it past the one
              // this layer guarantees.
              MAX_BYTES: String(
                Math.min(file.maxBytes ?? MAX_SANDBOX_URL_MOUNT_BYTES, MAX_SANDBOX_URL_MOUNT_BYTES)
              ),
            },
            timeoutMs: Math.min(300_000, remainingSandboxBudgetMs(opts.signal)),
            maxOutputBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
            signal: opts.signal,
            rootUser: opts.rootUser,
          })
        } catch (error) {
          throwIfAborted(opts.signal)
          throw new Error(
            `Failed to fetch mounted file into sandbox at ${file.path}: ${getErrorMessage(error)}`
          )
        }
        throwIfAborted(opts.signal)
        throwIfSandboxTimedOut(result)
        // Providers differ on whether a non-zero exit throws, so the exit code is
        // checked explicitly — a silently-missing mount is exactly what this guard
        // exists to prevent.
        if (result.exitCode !== 0) {
          // Daytona merges streams into stdout, so fall back to it for the real error.
          throw new Error(
            `Failed to fetch mounted file into sandbox at ${file.path}: ${result.stderr || result.stdout || `curl exited ${result.exitCode}`}`
          )
        }
        fetchedByUrl.push(file.path)
      } else if (file.encoding === 'base64') {
        const buf = Buffer.from(file.content, 'base64')
        await sandbox.writeFile(
          path,
          buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
        )
        remainingSandboxBudgetMs(opts.signal)
        writtenInline.push(file.path)
      } else {
        await sandbox.writeFile(path, file.content)
        remainingSandboxBudgetMs(opts.signal)
        writtenInline.push(file.path)
      }
    }
    if (opts.persistent) {
      await withSandboxFilePublication(
        sandbox,
        file.path,
        {
          overwrite: true,
          signal: opts.signal,
          timeoutMs: remainingSandboxBudgetMs(opts.signal),
          rootUser: opts.rootUser,
        },
        materialize
      )
    } else {
      await materialize(file.path)
    }
  }

  // Split counts so it's visible whether a mount was fetched in-sandbox (by presigned URL, no bytes
  // through the web process) or written inline.
  logger.info('Materialized sandbox inputs', {
    sandboxId: sandbox.sandboxId,
    fetchedByUrlCount: fetchedByUrl.length,
    writtenInlineCount: writtenInline.length,
    fetchedByUrl,
    writtenInline,
  })
}

const PRIVATE_INPUT_ENVIRONMENT_VARIABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

interface PrivateInputFiles {
  environment: Record<string, string>
  cleanup(): Promise<void>
}

/**
 * Writes internal runtime payloads to generated paths after user-controlled
 * mounts have been materialized. The returned environment contains paths only.
 */
async function writeSandboxPrivateInputs(
  sandbox: SandboxHandle,
  inputs: SandboxPrivateInput[] | undefined,
  signal: AbortSignal,
  persistent: boolean
): Promise<PrivateInputFiles> {
  const paths: string[] = []
  const environment: Record<string, string> = Object.create(null)
  const cleanup = async (): Promise<void> => {
    /** One-shot sandboxes reclaim these files with their existing whole-machine teardown. */
    if (!persistent) return
    const results = await Promise.allSettled(paths.map((path) => sandbox.removeFile(path)))
    const failed = results.filter((result) => result.status === 'rejected').length
    if (failed)
      logger.warn('Failed to remove temporary runtime inputs', {
        sandboxId: sandbox.sandboxId,
        files: failed,
      })
  }
  if (!inputs?.length) return { environment, cleanup }
  throwIfAborted(signal)

  const seenEnvironmentVariables = new Set<string>()
  for (const input of inputs) {
    if (!PRIVATE_INPUT_ENVIRONMENT_VARIABLE_PATTERN.test(input.environmentVariable)) {
      throw new Error('Invalid private sandbox input environment variable')
    }
    if (seenEnvironmentVariables.has(input.environmentVariable)) {
      throw new Error('Duplicate private sandbox input environment variable')
    }
    seenEnvironmentVariables.add(input.environmentVariable)
  }

  const pathPrefix = `/tmp/.sim-private-input-${generateShortId(16)}`
  try {
    for (let index = 0; index < inputs.length; index += 1) {
      throwIfAborted(signal)
      const input = inputs[index]
      const path = `${pathPrefix}-${index}`
      /** A failed upload can have written bytes before losing its acknowledgement. */
      paths.push(path)
      await sandbox.writeFile(path, input.content)
      throwIfAborted(signal)
      remainingSandboxBudgetMs(signal)
      environment[input.environmentVariable] = path
    }
    return { environment, cleanup }
  } catch (error) {
    await cleanup()
    throwIfAborted(signal)
    throw error
  }
}

/**
 * Marker prefix for the serialized code result printed to stdout. Emitters
 * (the wrapper builders in the function-execute route) interpolate this
 * constant so producer and parser cannot drift.
 */
export const SIM_RESULT_PREFIX = '__SIM_RESULT__='

/**
 * Extracts the `__SIM_RESULT__=` marker line from stdout and parses its JSON
 * payload. Takes the LAST marker line: the wrapper prints its marker after all
 * user output, so an earlier user-printed line with the same prefix (debug
 * output, a grepped log) never shadows the real result. `parseFailed` means
 * the last marker's payload was not valid JSON — `rawPayload` carries it so
 * callers whose markers are user-authored (shell) can fall back to the plain
 * string, while wrapper-backed callers treat it as transport corruption.
 */
function extractSimResult(stdout: string): {
  result: unknown
  cleanedStdout: string
  parseFailed: boolean
  rawPayload?: string
} {
  const lines = stdout.split('\n')
  let markerIndex = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith(SIM_RESULT_PREFIX)) {
      markerIndex = i
      break
    }
  }
  if (markerIndex === -1) {
    return { result: null, cleanedStdout: stdout, parseFailed: false }
  }
  const rawPayload = lines[markerIndex].slice(SIM_RESULT_PREFIX.length)
  let result: unknown = null
  let parseFailed = false
  try {
    result = JSON.parse(rawPayload)
  } catch {
    parseFailed = true
  }
  const filteredLines = lines.filter((l) => !l.startsWith(SIM_RESULT_PREFIX))
  if (filteredLines.length > 0 && filteredLines[filteredLines.length - 1] === '') {
    filteredLines.pop()
  }
  return { result, cleanedStdout: filteredLines.join('\n'), parseFailed, rawPayload }
}

const SIM_RESULT_CORRUPTED_ERROR =
  'Sandbox result was corrupted in transport (the __SIM_RESULT__ line failed to parse). ' +
  "Do not trust or persist this call's output. For large results, write the content to a " +
  'file inside the sandbox and export it via outputs.files[].sandboxPath instead of returning it.'

async function readSandboxOutputFile(
  sandbox: SandboxHandle,
  outputSandboxPath: string,
  maxBytes: number,
  options?: { signal?: AbortSignal }
): Promise<{ content: string; byteLength: number } | undefined> {
  try {
    return await sandbox.readFileWithLimit(outputSandboxPath, {
      maxBytes,
      encoding: isBinarySandboxPath(outputSandboxPath) ? 'base64' : 'utf8',
      signal: options?.signal,
    })
  } catch (error) {
    if (isSandboxOutputLimitError(error) || isSandboxOutputFileError(error)) throw error
    logger.warn('Failed to read requested sandbox output file', {
      sandboxId: sandbox.sandboxId,
    })
    throw error
  }
}

async function inspectSandboxOutputFileSize(
  sandbox: SandboxHandle,
  outputSandboxPath: string
): Promise<number> {
  try {
    const size = await sandbox.getFileSize(outputSandboxPath)
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error('Sandbox returned an invalid output file size')
    }
    return size
  } catch (error) {
    if (isSandboxOutputLimitError(error) || isSandboxOutputFileError(error)) throw error
    logger.warn('Failed to inspect requested sandbox output file', {
      sandboxId: sandbox.sandboxId,
    })
    throw error
  }
}

function requestedOutputSandboxPaths(req: {
  outputSandboxPath?: string
  outputSandboxPaths?: string[]
}): string[] {
  return [
    ...new Set([
      ...(req.outputSandboxPaths ?? []),
      ...(req.outputSandboxPath ? [req.outputSandboxPath] : []),
    ]),
  ]
}

/**
 * Enumerates the harvest directory, refusing anything it cannot return in full —
 * too many files, or nesting past what the listing reaches — before a single
 * byte is read. Sorted so a multi-file result is stable run to run rather than
 * inheriting whatever order the provider happened to return.
 *
 * `declaredPaths` are the files the request already named. One sitting inside the
 * directory is dropped rather than harvested a second time, and the rest count
 * toward the ceiling: the limit is what one execution exports, not what one
 * directory holds, so declaring and harvesting cannot spend it twice.
 */
async function listOutputDirectoryFiles(
  sandbox: SandboxHandle,
  outputSandboxDir: string,
  declaredPaths: ReadonlySet<string>,
  signal: AbortSignal,
  reported: SandboxDirectoryEntry[] | undefined
): Promise<SandboxDirectoryEntry[]> {
  let listed = reported
  if (!listed) {
    try {
      listed = await sandbox.listFiles(outputSandboxDir, { depth: SANDBOX_OUTPUT_DIR_MAX_DEPTH })
    } catch (error) {
      // The directory is created before user code runs, so the only way it can be
      // missing now is that the code removed it. Providers report that as a raw
      // `lstat ... no such file or directory`, which reads like a Sim fault; say
      // what actually happened instead. Anything else propagates untouched rather
      // than being flattened into "produced nothing".
      if (/not_?found|no such file|ENOENT/i.test(getErrorMessage(error))) {
        throw new SandboxOutputDirectoryMissingError(outputSandboxDir)
      }
      throw error
    }
  }
  const entries = listed.filter((entry) => entry.relativePath !== SANDBOX_OUTPUT_DIR_SENTINEL)
  remainingSandboxBudgetMs(signal)

  // A directory sitting exactly at the traversal limit still has unlisted
  // contents, and the providers report no truncation of their own. Refuse
  // rather than return a partial harvest: a file the code wrote and the caller
  // never receives is worse than an error naming the reason.
  const truncatedAt = entries.find(
    (entry) =>
      entry.kind === 'directory' &&
      entry.relativePath.split('/').length >= SANDBOX_OUTPUT_DIR_MAX_DEPTH
  )
  if (truncatedAt) {
    throw new SandboxOutputDepthError(
      `${outputSandboxDir}/${truncatedAt.relativePath}`,
      SANDBOX_OUTPUT_DIR_MAX_DEPTH
    )
  }

  const files = entries.filter((entry) => entry.kind === 'file' && !declaredPaths.has(entry.path))
  const exported = declaredPaths.size + files.length
  if (exported > MAX_SANDBOX_OUTPUT_FILES) {
    throw new SandboxOutputFileCountError(exported, outputSandboxDir)
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * Brings the harvest directory into existence before user code runs.
 *
 * Owned here rather than by the caller's runtime prologue because
 * `outputSandboxDir` is this layer's contract: a caller that asks for a harvest
 * must not also have to know it is responsible for creating the directory, or
 * the first write in their code is ENOENT. A handle whose launch creates the
 * directory is handed it as the run's `outputDirectory` instead.
 */
async function ensureSandboxOutputDir(
  sandbox: SandboxHandle,
  outputSandboxDir: string | undefined,
  signal: AbortSignal
): Promise<void> {
  if (!outputSandboxDir || sandbox.createsOutputDirectoryAtLaunch) return
  await sandbox.writeFile(`${outputSandboxDir}/${SANDBOX_OUTPUT_DIR_SENTINEL}`, '')
  remainingSandboxBudgetMs(signal)
}

/** The run option that has a launch-creating handle make the output directory itself. */
function launchOutputDirectory(
  sandbox: SandboxHandle,
  outputSandboxDir: string | undefined
): { outputDirectory?: string } {
  return outputSandboxDir && sandbox.createsOutputDirectoryAtLaunch
    ? { outputDirectory: outputSandboxDir }
    : {}
}

/**
 * Reads back what the run exported. `reportedListing` is the output directory's listing as the
 * run's launcher reported it; without one the directory is listed here.
 */
async function collectExportedFiles(
  sandbox: SandboxHandle,
  req: { outputSandboxPath?: string; outputSandboxPaths?: string[]; outputSandboxDir?: string },
  options: { signal: AbortSignal; reportedListing: SandboxDirectoryEntry[] | undefined }
): Promise<{
  exportedFiles?: Record<string, string>
  exportedFileContent?: string
  collectedFiles?: SandboxCollectedFile[]
}> {
  const readablePaths: string[] = []
  let totalOutputBytes = 0
  for (const outputSandboxPath of requestedOutputSandboxPaths(req)) {
    const size = await inspectSandboxOutputFileSize(sandbox, outputSandboxPath)
    remainingSandboxBudgetMs(options.signal)
    totalOutputBytes += size
    if (totalOutputBytes > MAX_SANDBOX_OUTPUT_BYTES) {
      throw new SandboxOutputLimitError(totalOutputBytes)
    }
    readablePaths.push(outputSandboxPath)
  }

  // Sized into the same running total as the declared paths, so an execution
  // cannot spend the byte ceiling twice by both declaring and harvesting. The
  // listing applies the same rule to the file-count ceiling and drops a declared
  // path that happens to sit inside the harvest directory — double-billing it
  // would reject a single output larger than half the ceiling as oversized.
  const declaredPaths = new Set(readablePaths)
  const discovered = req.outputSandboxDir
    ? await listOutputDirectoryFiles(
        sandbox,
        req.outputSandboxDir,
        declaredPaths,
        options.signal,
        options.reportedListing
      )
    : []
  for (const entry of discovered) {
    totalOutputBytes += entry.size
    if (totalOutputBytes > MAX_SANDBOX_OUTPUT_BYTES) {
      throw new SandboxOutputLimitError(totalOutputBytes)
    }
  }

  const exportedFiles: Record<string, string> = {}
  let readOutputBytes = 0
  for (const outputSandboxPath of readablePaths) {
    try {
      const file = await readSandboxOutputFile(
        sandbox,
        outputSandboxPath,
        MAX_SANDBOX_OUTPUT_BYTES - readOutputBytes,
        options
      )
      if (file !== undefined) {
        remainingSandboxBudgetMs(options.signal)
        readOutputBytes += file.byteLength
        exportedFiles[outputSandboxPath] = file.content
      }
    } catch (error) {
      if (isSandboxOutputLimitError(error)) {
        throw new SandboxOutputLimitError(
          readOutputBytes + error.attemptedBytes,
          MAX_SANDBOX_OUTPUT_BYTES
        )
      }
      throw error
    }
  }

  const collectedFiles: SandboxCollectedFile[] = []
  for (const entry of discovered) {
    try {
      // Always base64: a harvested filename is arbitrary, and the extension
      // allowlist that picks an encoding for a declared path would decode a
      // `.parquet` or an extensionless binary as utf8 — substituting U+FFFD and
      // delivering corruption that still looks like a valid file.
      const file = await sandbox.readFileWithLimit(entry.path, {
        maxBytes: MAX_SANDBOX_OUTPUT_BYTES - readOutputBytes,
        encoding: 'base64',
        signal: options.signal,
      })
      remainingSandboxBudgetMs(options.signal)
      readOutputBytes += file.byteLength
      collectedFiles.push({
        path: entry.path,
        relativePath: entry.relativePath,
        contentBase64: file.content,
        byteLength: file.byteLength,
      })
    } catch (error) {
      if (isSandboxOutputLimitError(error)) {
        throw new SandboxOutputLimitError(
          readOutputBytes + error.attemptedBytes,
          MAX_SANDBOX_OUTPUT_BYTES
        )
      }
      // Unlike a declared path, a harvested file was just observed to exist, so
      // a failed read is an anomaly rather than a caller mistake. Dropping it
      // would silently lose output the code successfully produced.
      throw error
    }
  }

  return {
    exportedFileContent: req.outputSandboxPath ? exportedFiles[req.outputSandboxPath] : undefined,
    exportedFiles: Object.keys(exportedFiles).length ? exportedFiles : undefined,
    collectedFiles: collectedFiles.length ? collectedFiles : undefined,
  }
}

/**
 * Floor on what is left for the user's code after a runtime install. Below this
 * the run is not worth attempting — but reporting "your code timed out" would
 * still be the wrong story, so the install's own budget is capped to leave it.
 */
const MIN_CODE_BUDGET_MS = 15_000

/**
 * How long a runtime dependency install may take before it must yield to the
 * code it is installing for. Capped by {@link RUNTIME_INSTALL_TIMEOUT_MS} and by
 * whatever the caller's budget leaves after reserving {@link MIN_CODE_BUDGET_MS}.
 */
function installBudgetMs(timeoutMs: number): number {
  return Math.max(0, Math.min(RUNTIME_INSTALL_TIMEOUT_MS, timeoutMs - MIN_CODE_BUDGET_MS))
}

/**
 * Held back from the code's own budget when an execution will export files.
 *
 * The export runs after the code succeeds and draws on the same wall clock, so
 * without a reserve a long install plus long-running code can time out during
 * the read — destroying work the code already finished, under an error that
 * only says "timeout".
 */
const MIN_EXPORT_BUDGET_MS = 10_000

/**
 * Held back from a workbench run without an export reserve, capped at a quarter of its budget,
 * so the run's own timeout answers and reports its progress before the call's deadline.
 */
const MAX_TIMEOUT_REPORT_BUDGET_MS = 4_000

/**
 * The budget handed to user code, less an export reserve when this request will
 * read files back. Short budgets are left alone: taking the reserve out of one
 * would starve the code to buy time for an export it never reaches. A workbench
 * run, whose timeout reports progress, still keeps a smaller report reserve.
 */
function codeBudgetMs(
  req: { outputSandboxPath?: string; outputSandboxPaths?: string[]; outputSandboxDir?: string },
  signal: AbortSignal,
  reportsTimeout: boolean
): number {
  const remainingMs = remainingSandboxBudgetMs(signal)
  const exportsFiles = Boolean(
    req.outputSandboxDir || req.outputSandboxPath || req.outputSandboxPaths?.length
  )
  if (exportsFiles && remainingMs > MIN_EXPORT_BUDGET_MS * 2) {
    return remainingMs - MIN_EXPORT_BUDGET_MS
  }
  if (!reportsTimeout) return remainingMs
  return remainingMs - Math.min(MAX_TIMEOUT_REPORT_BUDGET_MS, Math.floor(remainingMs / 4))
}

/**
 * Installs a runtime sandbox's dependencies out of the caller's budget and
 * uses the shared wall-clock budget, so creation and every later phase consume
 * the same deadline rather than receiving independent timeout allowances.
 */
async function provisionWithinBudget(
  sandbox: SandboxHandle,
  selected: ResolvedSandbox | null,
  signal: AbortSignal
): Promise<void> {
  if (!selected) return
  try {
    await provisionRuntimeDependencies(sandbox, selected, {
      timeoutMs: installBudgetMs(remainingSandboxBudgetMs(signal)),
      signal,
    })
  } catch (error) {
    throwIfAborted(signal)
    throw error
  }
  throwIfAborted(signal)
}

/** Confidentiality checks also run on provider failures, before their diagnostics can escape. */
async function acceptSessionOutputHistory(
  session: SandboxSessionRequest | undefined,
  machine: { providerId: SandboxProviderId; sandboxId: string }
): Promise<void> {
  if (!session) return
  const provenance = await readSessionSecretProvenance(session.key, machine)
  if (session.acceptOutputProvenance) await session.acceptOutputProvenance(provenance)
  else if (provenance.status !== 'exact' || provenance.entries.length > 0)
    throw new Error('Workbench output withheld because its secret provenance is unavailable')
}

async function executeInSandboxWithinBudget(
  // The budget wrapper always injects the signal; the required-signal type states that
  // invariant instead of a cast hiding it.
  req: SandboxExecutionRequest & { signal: AbortSignal },
  phases: SandboxPhaseTimer
): Promise<SandboxExecutionResult> {
  const { code, language, signal } = req
  const kind = req.sandboxKind ?? 'code'
  throwIfAborted(signal)

  // Resolved before the sandbox is created so a selection that cannot be honored
  // fails without spending a provider create.
  const endResolve = phases.start('resolve')
  const selected = await resolveWorkspaceSandbox({
    kind,
    language,
    workspaceId: req.workspaceId,
    sandboxId: req.sandboxId,
  })
  endResolve()
  throwIfAborted(signal)

  const endLease = phases.start('lease')
  const lease = await leaseSandbox(
    kind,
    {
      language,
      imageRef: selected?.imageRef,
      lifetimeMs: remainingSandboxBudgetMs(signal),
    },
    selected,
    signal,
    req.meterUsage,
    req.session,
    phases
  )
  endLease()
  const created = lease.created
  const sandbox = created.sandbox
  const sandboxId = sandbox.sandboxId
  const sessionField = lease.session ? { sandboxSession: lease.session } : {}
  let billableResult: SandboxExecutionResult | undefined
  let billableOutputError: unknown
  let privateInputFiles: PrivateInputFiles | undefined

  try {
    throwIfAborted(signal)
    // Inside the try so a failed install or mount still releases the sandbox via
    // the finally below. Dependencies land before the inputs so user code and its
    // mounts always see a complete environment.
    //
    const endPrepare = phases.start('prepare')
    if (lease.session && req.session)
      await recordSessionFileInput(
        req.session.key,
        { providerId: created.providerId, sandboxId },
        req.session.unprovenancedInputs || Object.keys(selected?.envs ?? {}).length
          ? { status: 'unknown' }
          : (req.session.inputProvenance?.() ?? sandboxSessionInputProvenance())
      )
    await provisionWithinBudget(sandbox, selected, signal)
    await writeSandboxInputs(sandbox, req.sandboxFiles, {
      signal,
      persistent: Boolean(lease.session),
    })
    // Separate paths, so the two writes overlap; private inputs that landed are still cleaned up
    // when the output directory fails.
    const [outputDir, privateInputs] = await Promise.allSettled([
      ensureSandboxOutputDir(sandbox, req.outputSandboxDir, signal),
      writeSandboxPrivateInputs(sandbox, req.privateInputs, signal, Boolean(lease.session)),
    ])
    if (privateInputs.status === 'rejected') {
      throw outputDir.status === 'rejected' ? outputDir.reason : privateInputs.reason
    }
    privateInputFiles = privateInputs.value
    if (outputDir.status === 'rejected') throw outputDir.reason
    endPrepare()
    const executionEnvironment = {
      ...selected?.envs,
      ...req.session?.envs,
      ...(req.session?.cli
        ? { PATH: sessionCommandPath(req.session, selected?.envs?.PATH ?? SANDBOX_SYSTEM_PATH) }
        : {}),
      ...privateInputFiles.environment,
      ...(req.session && req.outputSandboxDir ? { SIM_OUTPUT_DIR: req.outputSandboxDir } : {}),
    }
    const hasExecutionEnvironment =
      selected?.envs !== undefined ||
      req.session?.envs !== undefined ||
      req.session?.cli !== undefined ||
      (req.session !== undefined && req.outputSandboxDir !== undefined) ||
      Object.keys(privateInputFiles.environment).length > 0

    let execution: SandboxCodeResult
    let runTimeoutMs = 0
    try {
      const endRun = phases.start('run')
      execution = await launchWithVerifiedCli(
        sandbox,
        lease,
        req.session,
        signal,
        phases,
        (verifyCli) => {
          runTimeoutMs = codeBudgetMs(req, signal, Boolean(lease.session))
          return sandbox.runCode(code, {
            timeoutMs: runTimeoutMs,
            javascriptPreload: buildJavaScriptRuntimeBindingsSource(req.runtimeBindings ?? []),
            maxOutputBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
            signal,
            ...(hasExecutionEnvironment ? { envs: executionEnvironment } : {}),
            ...launchOutputDirectory(sandbox, req.outputSandboxDir),
            verifyCli,
          })
        }
      )
      endRun()
    } catch (error) {
      throwIfAborted(signal)
      throw error
    }
    await throwIfRunTimedOut(execution, [execution.text, execution.stdout, execution.stderr], {
      sandbox,
      lease,
      outputSandboxDir: req.outputSandboxDir,
      timeoutMs: runTimeoutMs,
      signal,
    })
    throwIfAborted(signal)

    if (execution.error) {
      const errorMessage = `${execution.error.name}: ${execution.error.value}`
      logger[failedRunLogLevel(execution)]('Sandbox execution failed', {
        sandboxId,
        exitCode: execution.exitCode,
        hasTraceback: Boolean(execution.error.traceback),
      })
      const executionResult = {
        result: null,
        stdout: execution.error.traceback || errorMessage,
        error: errorMessage,
        sandboxId,
        ...sessionField,
      }
      if (execution.providerFailure !== 'provider_limit') billableResult = executionResult
      return executionResult
    }

    // Distinct sources (final-expression text, stdout, stderr) join with '\n' so
    // the marker is found no matter which stream carried it. Each individual
    // stream is already concatenated verbatim by the provider, because injecting
    // a newline at chunk boundaries corrupted large single-line payloads.
    const combinedOutput = [execution.text, execution.stdout, execution.stderr]
      .filter(Boolean)
      .join('\n')

    const extraction = extractSimResult(combinedOutput)
    const cleanedStdout = extraction.cleanedStdout

    // The wrapper always emits valid single-line JSON, so a marker that fails
    // to parse means the payload was mangled in transport — never persist it.
    if (extraction.parseFailed) {
      logger.error('Sandbox result marker failed to parse', {
        sandboxId,
        stdoutLength: execution.stdout.length,
      })
      return {
        result: null,
        stdout: cleanedStdout,
        error: SIM_RESULT_CORRUPTED_ERROR,
        sandboxId,
        ...sessionField,
      }
    }

    billableResult = {
      result: extraction.result,
      stdout: cleanedStdout,
      sandboxId,
      ...sessionField,
    }
    try {
      const endCollect = phases.start('collect')
      const { exportedFiles, exportedFileContent, collectedFiles } = await collectExportedFiles(
        sandbox,
        req,
        { signal, reportedListing: execution.outputListing }
      )
      endCollect()
      throwIfAborted(signal)
      billableResult.exportedFileContent = exportedFileContent
      billableResult.exportedFiles = exportedFiles
      billableResult.collectedFiles = collectedFiles
    } catch (error) {
      /*
       * A harvest that cannot return what the run produced — too many files, too
       * deep, or an output directory the code deleted — is the caller's to fix
       * and arrives only after the sandbox has already executed. It belongs with
       * the other post-completion export failures the policy bills, not with the
       * provider failures it absorbs; leaving it out let a completed run whose
       * code wrote one file too many go free.
       */
      if (
        isSandboxOutputLimitError(error) ||
        isSandboxOutputFileError(error) ||
        isSandboxOutputNotExportableError(error)
      ) {
        billableOutputError = error
      }
      throw error
    }
    return billableResult
  } finally {
    const cleanupStartedAtMs = Date.now()
    const cost = calculateSandboxCost(created, cleanupStartedAtMs)
    if (cost && billableResult) billableResult.cost = cost
    if (cost && billableOutputError) {
      attachTrustedSandboxOutputCost(billableOutputError, cost)
    }
    const endRelease = phases.start('release')
    try {
      await privateInputFiles?.cleanup()
      await lease.release()
    } finally {
      await acceptSessionOutputHistory(lease.session ? req.session : undefined, {
        providerId: created.providerId,
        sandboxId,
      })
      endRelease()
    }
  }
}

export function executeInSandbox(req: SandboxExecutionRequest): Promise<SandboxExecutionResult> {
  return withSandboxExecutionBudget(
    req.timeoutMs,
    req.signal,
    Boolean(req.session && !req.meterUsage),
    (signal) =>
      withPhaseTimings((phases) => executeInSandboxWithinBudget({ ...req, signal }, phases))
  )
}

async function executeShellInSandboxWithinBudget(
  req: SandboxShellExecutionRequest & { signal: AbortSignal },
  phases: SandboxPhaseTimer
): Promise<SandboxExecutionResult> {
  const { code, envs, signal } = req
  const kind = req.sandboxKind ?? 'shell'
  throwIfAborted(signal)

  // No language is passed: a shell execution runs commands rather than a language
  // runtime, so whichever language the sandbox carries is the one it installs.
  const endResolve = phases.start('resolve')
  const selected = await resolveWorkspaceSandbox({
    kind,
    workspaceId: req.workspaceId,
    sandboxId: req.sandboxId,
  })
  endResolve()
  throwIfAborted(signal)

  const endLease = phases.start('lease')
  const lease = await leaseSandbox(
    kind,
    { imageRef: selected?.imageRef, lifetimeMs: remainingSandboxBudgetMs(signal) },
    selected,
    signal,
    req.meterUsage,
    req.session,
    phases
  )
  endLease()
  const created = lease.created
  const sandbox = created.sandbox
  const sandboxId = sandbox.sandboxId
  const sessionField = lease.session ? { sandboxSession: lease.session } : {}
  let billableResult: SandboxExecutionResult | undefined
  let billableOutputError: unknown
  let privateInputFiles: PrivateInputFiles | undefined

  try {
    throwIfAborted(signal)
    // Inside the try so a failed install or mount still releases the sandbox via
    // the finally below. The install shares the caller's budget rather than adding
    // to it — see the note in `executeInSandbox`.
    const endPrepare = phases.start('prepare')
    if (lease.session && req.session)
      await recordSessionFileInput(
        req.session.key,
        { providerId: created.providerId, sandboxId },
        req.session.unprovenancedInputs || Object.keys(selected?.envs ?? {}).length
          ? { status: 'unknown' }
          : (req.session.inputProvenance?.() ?? sandboxSessionInputProvenance())
      )
    await provisionWithinBudget(sandbox, selected, signal)
    // Before the inputs: a URL mount fetched as root leaves the shared `/tmp/sim` parent
    // root-owned, and a provider whose file writes run as the sandbox user (Kubernetes) could
    // then no longer create the output directory beside it.
    await ensureSandboxOutputDir(sandbox, req.outputSandboxDir, signal)
    await writeSandboxInputs(sandbox, req.sandboxFiles, {
      rootUser: !lease.session,
      signal,
      persistent: Boolean(lease.session),
    })
    privateInputFiles = await writeSandboxPrivateInputs(
      sandbox,
      req.privateInputs,
      signal,
      Boolean(lease.session)
    )
    endPrepare()

    let result: SandboxCommandResult
    let runTimeoutMs = 0
    try {
      const endRun = phases.start('run')
      const commandEnvironment = {
        ...selected?.envs,
        ...envs,
        ...req.session?.envs,
        PATH: sessionCommandPath(req.session, selected?.envs?.PATH ?? SANDBOX_SYSTEM_PATH),
        ...privateInputFiles.environment,
        ...(req.session && req.outputSandboxDir ? { SIM_OUTPUT_DIR: req.outputSandboxDir } : {}),
      }
      result = await launchWithVerifiedCli(
        sandbox,
        lease,
        req.session,
        signal,
        phases,
        (verifyCli) => {
          runTimeoutMs = codeBudgetMs(req, signal, Boolean(lease.session))
          return sandbox.runCommand(code, {
            envs: commandEnvironment,
            timeoutMs: runTimeoutMs,
            maxOutputBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
            signal,
            rootUser: !lease.session,
            atMostOnce: true,
            ...launchOutputDirectory(sandbox, req.outputSandboxDir),
            verifyCli,
          })
        }
      )
      endRun()
    } catch (error) {
      throwIfAborted(signal)
      throw error
    }
    await throwIfRunTimedOut(result, [result.stdout, result.stderr], {
      sandbox,
      lease,
      outputSandboxDir: req.outputSandboxDir,
      timeoutMs: runTimeoutMs,
      signal,
    })
    throwIfAborted(signal)

    const stdout = [result.stdout, result.stderr].filter(Boolean).join('\n')

    if (result.exitCode !== 0) {
      // Daytona merges both streams into stdout (stderr is always empty), so fall
      // back to stdout for the real command output before the generic message.
      const output = result.stderr || result.stdout
      const errorMessage = output
        ? `${describeProcessExit(result.exitCode)}: ${output}`
        : describeProcessExit(result.exitCode)
      logger[failedRunLogLevel(result)]('Sandbox shell execution error', {
        sandboxId,
        exitCode: result.exitCode,
      })
      const executionResult = {
        result: null,
        stdout,
        error: errorMessage,
        sandboxId,
        ...sessionField,
      }
      if (result.providerFailure !== 'provider_limit') billableResult = executionResult
      return executionResult
    }

    // Shell scripts have no wrapper: any __SIM_RESULT__ line is user-authored
    // (e.g. `echo "__SIM_RESULT__=$STATUS"`), so a non-JSON payload is a plain
    // string result, not transport corruption.
    const extraction = extractSimResult(stdout)
    const parsed = extraction.parseFailed ? extraction.rawPayload : extraction.result

    billableResult = {
      result: parsed,
      stdout: extraction.cleanedStdout,
      sandboxId,
      ...sessionField,
    }
    try {
      const endCollect = phases.start('collect')
      const { exportedFiles, exportedFileContent, collectedFiles } = await collectExportedFiles(
        sandbox,
        req,
        { signal, reportedListing: result.outputListing }
      )
      endCollect()
      throwIfAborted(signal)
      billableResult.exportedFileContent = exportedFileContent
      billableResult.exportedFiles = exportedFiles
      billableResult.collectedFiles = collectedFiles
    } catch (error) {
      /*
       * A harvest that cannot return what the run produced — too many files, too
       * deep, or an output directory the code deleted — is the caller's to fix
       * and arrives only after the sandbox has already executed. It belongs with
       * the other post-completion export failures the policy bills, not with the
       * provider failures it absorbs; leaving it out let a completed run whose
       * code wrote one file too many go free.
       */
      if (
        isSandboxOutputLimitError(error) ||
        isSandboxOutputFileError(error) ||
        isSandboxOutputNotExportableError(error)
      ) {
        billableOutputError = error
      }
      throw error
    }
    return billableResult
  } finally {
    const cleanupStartedAtMs = Date.now()
    const cost = calculateSandboxCost(created, cleanupStartedAtMs)
    if (cost && billableResult) billableResult.cost = cost
    if (cost && billableOutputError) {
      attachTrustedSandboxOutputCost(billableOutputError, cost)
    }
    const endRelease = phases.start('release')
    try {
      await privateInputFiles?.cleanup()
      await lease.release()
    } finally {
      await acceptSessionOutputHistory(lease.session ? req.session : undefined, {
        providerId: created.providerId,
        sandboxId,
      })
      endRelease()
    }
  }
}

export function executeShellInSandbox(
  req: SandboxShellExecutionRequest
): Promise<SandboxExecutionResult> {
  return withSandboxExecutionBudget(
    req.timeoutMs,
    req.signal,
    Boolean(req.session && !req.meterUsage),
    (signal) =>
      withPhaseTimings((phases) => executeShellInSandboxWithinBudget({ ...req, signal }, phases))
  )
}

/** Result of one command run inside a Pi sandbox. */
interface PiSandboxCommandResult {
  stdout: string
  stderr: string
  exitCode: number
}

/** Runs commands and moves files inside a live Pi sandbox. */
export interface PiSandboxRunner {
  run(
    command: string,
    options: {
      envs?: Record<string, string>
      timeoutMs: number
      onStdout?: (chunk: string) => void
      onStderr?: (chunk: string) => void
    }
  ): Promise<PiSandboxCommandResult>
  readFile(path: string): Promise<string>
  /** Reads a binary file, refusing one over {@link MAX_SANDBOX_OUTPUT_BYTES}. */
  readFileBytes(path: string): Promise<ArrayBuffer>
  /**
   * Writes a file via the sandbox filesystem API. Bytes go through the provider
   * SDK, never a shell, so untrusted content (the assembled prompt, a commit
   * message) is delivered without any shell parsing — callers reference it by a
   * fixed path.
   */
  writeFile(path: string, content: string | ArrayBuffer): Promise<void>
}

/**
 * Creates a Pi sandbox, keeps it alive for the duration of `fn` (so the cloned
 * repo persists across the clone -> agent -> push commands), streams command
 * output, and always kills the sandbox afterward. Per-command envs are isolated,
 * so secrets handed to one command never leak into the next.
 *
 * `options.lifetimeMs` is the run's own budget from `resolvePiRunLifetimeMs`,
 * which a caller holding the execution signal can narrow below the provider
 * ceiling. Omitting it keeps that ceiling — correct for a caller with no
 * deadline to honor, and never longer than before.
 *
 * Options precede the callback so that adding one did not re-indent every
 * caller's sandbox body, which would have buried the change in whitespace.
 */
export async function withPiSandbox<T>(
  options: { lifetimeMs?: number; cost?: SandboxCostSink },
  fn: (runner: PiSandboxRunner) => Promise<T>
): Promise<T> {
  const lifetimeMs =
    options.lifetimeMs !== undefined ? options.lifetimeMs : resolvePiSandboxLifetimeMs()
  const created = await createSandbox('pi', { lifetimeMs }, Boolean(options.cost))
  const { sandbox } = created
  logger.info('Started Pi sandbox', { sandboxId: sandbox.sandboxId, lifetimeMs })

  const runner: PiSandboxRunner = {
    run: (command, options) =>
      sandbox.runCommand(command, {
        envs: options.envs,
        timeoutMs: options.timeoutMs,
        maxOutputBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
        rootUser: true,
        onStdout: options.onStdout,
        onStderr: options.onStderr,
      }),
    readFile: (path) => sandbox.readFile(path),
    readFileBytes: async (path) => {
      const { content } = await sandbox.readFileWithLimit(path, {
        maxBytes: MAX_SANDBOX_OUTPUT_BYTES,
        encoding: 'base64',
      })
      return Uint8Array.from(Buffer.from(content, 'base64')).buffer
    },
    writeFile: (path, content) => sandbox.writeFile(path, content),
  }

  let sessionCompleted = false
  try {
    const result = await fn(runner)
    sessionCompleted = true
    return result
  } finally {
    /*
     * Charged only for a session that ran to completion, which is the same rule
     * the Function path applies to its own outcomes: a run whose sandbox never
     * delivered is not billed, because a charge nobody can tie to delivered work
     * is not one worth defending. A session that ends by throwing — a provider
     * crash, a lifetime limit, a cancellation — is absorbed, and a create that
     * throws never reaches here at all.
     *
     * A command exiting non-zero is not a failure by this rule. `fn` returns
     * normally there, the agent produced its answer, and the Function path bills
     * its own non-zero exits for the same reason.
     *
     * Measured up to teardown rather than to the last command, so the window
     * covers the whole time the provider held the sandbox.
     */
    if (sessionCompleted) {
      const cost = calculateSandboxCost(created, Date.now())
      if (cost && options.cost) options.cost.total += cost.total
    }
    try {
      await sandbox.kill()
    } catch {
      await sandbox.kill().catch(() => {})
    }
  }
}
