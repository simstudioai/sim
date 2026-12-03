/**
 * Commands over the agent's process API: launch under an idempotency key, follow the NDJSON event
 * stream, reattach after a drop, and settle a session command as E2B's are settled.
 *
 * @packageDocumentation
 */
import { createLogger } from '@sim/logger'
import {
  NdjsonDecodeError,
  type ProcessEvent,
  readProcessEvents,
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
  type SandboxAgentClient,
  SandboxAgentRequestError,
} from '@/lib/execution/remote-sandbox/agent/client'
import { chunksWithin } from '@/lib/execution/remote-sandbox/agent/streams'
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
  MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
  SandboxOutputLimitError,
  SandboxProcessOutputBudget,
} from '@/lib/execution/remote-sandbox/output-limits'
import { assertSafeProcessEnvironment } from '@/lib/execution/remote-sandbox/process-environment'
import {
  SessionCliStaleError,
  SessionCliVerificationError,
} from '@/lib/execution/remote-sandbox/session-cli'
import type { RunCommandOptions, SandboxCommandResult } from '@/lib/execution/remote-sandbox/types'

const logger = createLogger('AgentSandboxCommand')

/** Launch-indeterminate errors name the agent: the handle does not know its control plane. */
const PROVIDER_LABEL = 'The sandbox agent'

/** Consecutive reattaches without new events before a command's outcome counts as lost. */
const MAX_STREAM_REATTACHES = 5
const REATTACH_BACKOFF = { baseMs: 250, maxMs: 5_000 }

/** An event stream silent for three heartbeats is dead, even if its socket never closes. */
const STREAM_IDLE_MS = 3 * SANDBOX_AGENT_HEARTBEAT_MS

/** How long a cancelled command may take to confirm its exit. */
const CANCEL_SETTLE_MS = 5_000

const PATH_ALIAS_PREFIX = '__SIM_COMMAND_PATH'

export const SANDBOX_LIFETIME_LIMIT_ERROR =
  'The sandbox reached the end of its lifetime before this command finished. The workflow timeout may be longer, but this Function call must finish within the sandbox lifetime.'

/** The sandbox a command runs in, as its handle knows it. */
export interface AgentCommandTarget {
  client: SandboxAgentClient
  sandboxId: string
  /** Present for a session sandbox, whose commands are claimed and settled. */
  sessionKey?: string
  /** The sandbox's deadline as currently known, read whenever an outcome is judged. */
  deadlineAtMs(): number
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
 * The command's outcome can no longer be observed. Past the sandbox deadline that is its
 * lifetime ending; otherwise an at-most-once caller gets an indeterminate failure rather than
 * a rerun, and anyone else a plain error.
 */
function outcomeLost(
  target: AgentCommandTarget,
  error: unknown,
  started: boolean,
  options: RunCommandOptions
): SandboxCommandResult {
  if (Date.now() >= target.deadlineAtMs()) {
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
export async function runAgentCommand(
  target: AgentCommandTarget,
  command: string,
  options: RunCommandOptions
): Promise<SandboxCommandResult> {
  options.signal?.throwIfAborted()
  assertSafeProcessEnvironment(options.envs)
  const prepared = preserveLoginShellPath(command, options.envs, PATH_ALIAS_PREFIX)
  const processKey = generateId()
  const sessionKey = target.sessionKey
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
    (stopping ??= target.client.stopProcess(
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
    await recordSandboxProcess({ id: processKey, sandboxId: target.sandboxId, sessionKey })
  }
  try {
    options.signal?.throwIfAborted()
    let response: Response
    try {
      response = await target.client.request(SANDBOX_AGENT_ROUTES.processes, {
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
      return outcomeLost(target, error, false, options)
    }

    let terminal: TerminalEvent | undefined
    let fruitlessReattaches = 0
    while (terminal === undefined) {
      const seqBefore = lastSeq
      try {
        terminal = await follow(response)
      } catch (error) {
        if (error instanceof ZodError || error instanceof NdjsonDecodeError) {
          return outcomeLost(target, error, started, options)
        }
        if (!(error instanceof StreamInterruptedError) || options.signal?.aborted) throw error
        fruitlessReattaches = lastSeq > seqBefore ? 1 : fruitlessReattaches + 1
        if (fruitlessReattaches > MAX_STREAM_REATTACHES) {
          return outcomeLost(target, error, started, options)
        }
        logger.warn('Sandbox agent event stream dropped; reattaching to the same process', {
          sandboxId: target.sandboxId,
          processKey,
          lastSeq,
        })
        await interruptibleSleep(
          backoffWithJitter(fruitlessReattaches, null, REATTACH_BACKOFF),
          options.signal
        )
        options.signal?.throwIfAborted()
        try {
          response = await target.client.request(sandboxAgentProcessEventsPath(processKey), {
            query: { from: String(lastSeq + 1) },
            signal: streamAbort.signal,
            timeout: false,
            headersTimeoutMs: STREAM_IDLE_MS,
            retry: true,
          })
        } catch (reattachError) {
          options.signal?.throwIfAborted()
          return outcomeLost(target, reattachError, started, options)
        }
      }
    }
    settled = true

    if (terminal.type === 'rejected') {
      if (terminal.reason === 'cli_stale') throw new SessionCliStaleError()
      if (terminal.reason === 'cli_check_failed') throw new SessionCliVerificationError()
      options.signal?.throwIfAborted()
      // The agent cancels a launch still in progress when the sandbox's lifetime runs out.
      if (terminal.reason === 'cancelled' && Date.now() >= target.deadlineAtMs()) {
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
