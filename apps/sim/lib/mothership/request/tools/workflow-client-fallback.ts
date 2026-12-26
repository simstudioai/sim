import { createLogger } from '@sim/logger'
import { interruptibleSleep, sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'
import type {
  AsyncCompletionSignal,
  AsyncTerminalCompletionSnapshot,
} from '@/lib/mothership/async-runs/lifecycle'
import {
  ASYNC_TOOL_CONFIRMATION_STATUS,
  ASYNC_TOOL_STATUS,
} from '@/lib/mothership/async-runs/lifecycle'
import {
  claimWorkflowToolExecution,
  getAsyncToolCall,
  getClaimedWorkflowExecutionId,
} from '@/lib/mothership/async-runs/repository'
import { CopilotDegradedReason } from '@/lib/mothership/observability/trace-attribute-values'
import { recordDegraded } from '@/lib/mothership/request/metrics'
import { waitForWorkflowToolCompletion } from '@/lib/mothership/request/tools/client'
import { settleClientToolCall } from '@/lib/mothership/request/tools/client-settlement.server'
import { toolStartWindowClosed } from '@/lib/mothership/request/tools/deadline'
import { reportPausedClientWorkflowTool } from '@/lib/mothership/request/tools/workflow-client-settlement'
import {
  createStructuralWorkflowToolCompletionData,
  getWorkflowToolCompletionMessage,
} from '@/lib/mothership/tools/workflow-tools'
import { getWorkflowExecutionLogStatus } from '@/lib/workflows/executor/execution-state'
import type { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const logger = createLogger('CopilotWorkflowClientFallback')

/** Which side actually ran the workflow for this tool call. */
type WorkflowToolWinner = 'client' | 'sim'

export interface WorkflowToolRaceOutcome {
  winner: WorkflowToolWinner
  /** Set when `winner === 'client'`; null means the client wait timed out. */
  completion?: AsyncTerminalCompletionSnapshot | null
  /** Set when `winner === 'sim'`. */
  signal?: AsyncCompletionSignal
  /** The execution id the server claimed, when it won. */
  boundExecutionId?: string
}

interface RaceWorkflowToolClientPickupParams {
  select?: string[]
  toolCallId: string
  workflowId?: string
  timeoutMs: number
  /** When the call's deadline passes: past it the server does not take the call over. */
  deadlineAt?: number
  graceMs: number
  /**
   * Asked once when the grace ends with no result: how much longer a view that attached during
   * the grace should get (0 for none). Bounded by `timeoutMs` like the grace itself.
   */
  extendGrace?: () => Promise<number>
  /**
   * How long to wait for a browser's run before settling the call still running (the frame's
   * `waitTimeoutMs`); the browser's run goes on. Undefined waits until it settles.
   */
  waitTimeoutMs?: number
  abortSignal?: AbortSignal
  registry?: ResolvedSecretTraceRegistry
  /** Runs the tool in-process; only invoked after the execution claim is won. */
  runOnServer: (boundExecutionId: string) => Promise<AsyncCompletionSignal>
}

/** How often a lapsed wait re-reads the call for the browser's claim. */
const CLIENT_CLAIM_POLL_MS = 5000

/**
 * Once `waitTimeoutMs` has passed, settles a browser-run workflow call as running in the
 * background, the same detach a browser sends on `pagehide`: its waiter answers the call with
 * the run's ids and the browser's run goes on, bound to the call, so a Stop still cancels it.
 * A call no browser has claimed yet, or whose run has no log yet, is re-read until it does or the
 * wait ends.
 */
async function detachClientRunAfterWait(params: {
  toolCallId: string
  workflowId?: string
  waitTimeoutMs: number
  signal: AbortSignal
}): Promise<void> {
  const { toolCallId, workflowId, signal } = params
  if (!workflowId) return
  let delayMs = params.waitTimeoutMs
  while (!signal.aborted) {
    await interruptibleSleep(delayMs, signal)
    delayMs = CLIENT_CLAIM_POLL_MS
    if (signal.aborted) return
    // A failed read is retried on the next poll.
    const row = await getAsyncToolCall(toolCallId).catch(() => undefined)
    if (row === undefined) continue
    if (!row) return
    // A call awaiting approval or pickup is re-read; one that settled or detached ends the watch.
    if (row.status === ASYNC_TOOL_STATUS.pending) continue
    if (row.status !== ASYNC_TOOL_STATUS.running) return
    const executionId = getClaimedWorkflowExecutionId(row.claimedBy)
    if (!executionId || row.clientWorkflowExecutionId !== executionId) continue
    // The claim precedes the run's log: answer running only once the run is readable by its id
    // and still going. A run that already ended is reported by its own settlement.
    const logged = await getWorkflowExecutionLogStatus(executionId, workflowId).catch(
      () => undefined
    )
    // A paused run's log stays `pending`. The execute route answers a run waiting on a person;
    // this covers that best-effort report failing.
    if (logged === 'pending') {
      const answered = await reportPausedClientWorkflowTool({
        toolCallId,
        executionId,
        workflowId,
      }).catch(() => false)
      if (answered) return
    }
    if (logged !== 'running') continue
    const status = ASYNC_TOOL_CONFIRMATION_STATUS.background
    const settled = await settleClientToolCall({
      toolCallId,
      status,
      message: getWorkflowToolCompletionMessage(status),
      data: createStructuralWorkflowToolCompletionData(status, workflowId, executionId),
      executionId,
      guard: { kind: 'open' },
    }).catch((error) => {
      logger.warn('Could not settle a lapsed browser workflow wait as running; retrying', {
        toolCallId,
        error: getSafeErrorDiagnostics(error),
      })
      return undefined
    })
    // A write that failed is retried on the next poll; one another transition beat ends the watch.
    if (settled !== undefined) return
  }
}

/**
 * Wait for a browser to run a workflow tool call, and run it here if none does.
 *
 * Workflow tools are client-routed, but the only thing that dispatches one is
 * the mounted chat view. A call frame that arrives while the user sits on a
 * different chat is picked up by nobody, and the turn used to park for the full
 * `timeoutMs` (an hour) before failing.
 *
 * After `graceMs` with no result, this competes for the same single-winner
 * execution claim that `/api/workflows/[id]/execute` takes on the browser's
 * behalf. Losing the claim means a browser started it through that route, so we
 * go back to waiting: the route reports the bound execution's outcome itself when
 * it settles, even if the browser has gone. Winning it means nobody was there, so
 * we run it in-process.
 * Because both sides contend on `claimedBy IS NULL`, the workflow can never run
 * twice — a browser arriving late gets a 409 it already treats as benign.
 */
export async function raceWorkflowToolClientPickup(
  params: RaceWorkflowToolClientPickupParams
): Promise<WorkflowToolRaceOutcome> {
  const { toolCallId, workflowId, timeoutMs, graceMs, abortSignal, registry, runOnServer } = params

  // Cancels only OUR client waiter once the server takes over, without
  // disturbing the caller's turn-level abort signal.
  const cancelClientWait = new AbortController()
  const clientWaitSignal = abortSignal
    ? AbortSignal.any([abortSignal, cancelClientWait.signal])
    : cancelClientWait.signal

  // Exactly one waiter for the whole race — a second one would double-consume
  // the confirmation and emit a duplicate tool result.
  const clientWait = waitForWorkflowToolCompletion({
    select: params.select,
    toolCallId,
    workflowId,
    timeoutMs,
    abortSignal: clientWaitSignal,
    registry,
  })
  if (params.waitTimeoutMs !== undefined) {
    const stopDetach = new AbortController()
    const stop = () => stopDetach.abort()
    void clientWait.then(stop, stop)
    detachClientRunAfterWait({
      toolCallId,
      workflowId,
      waitTimeoutMs: params.waitTimeoutMs,
      signal: AbortSignal.any([clientWaitSignal, stopDetach.signal]),
    }).catch((error) => {
      logger.warn('Could not settle a lapsed browser workflow wait as running', {
        toolCallId,
        workflowId,
        error: getSafeErrorDiagnostics(error),
      })
    })
  }

  // A caller-supplied timeout shorter than the grace must win, or the grace
  // would outlive the wait it is supposed to bound.
  const effectiveGraceMs = Math.min(graceMs, timeoutMs)

  const clientDone = clientWait.then((completion) => ({ kind: 'client' as const, completion }))
  const raceGrace = (ms: number) =>
    Promise.race([clientDone, sleep(ms).then(() => ({ kind: 'grace' as const }))])

  let first = await raceGrace(effectiveGraceMs)
  if (first.kind === 'grace' && params.extendGrace) {
    // The check counts toward the extension, and a result that lands during it wins at once.
    const checkStartedAt = Date.now()
    const extension = await Promise.race([
      clientDone,
      params
        .extendGrace()
        .catch(() => 0)
        .then((ms) => ({ kind: 'extend' as const, ms })),
    ])
    if (extension.kind === 'client') {
      first = extension
    } else {
      const extraMs =
        Math.min(extension.ms, timeoutMs - effectiveGraceMs) - (Date.now() - checkStartedAt)
      if (extraMs > 0) first = await raceGrace(extraMs)
    }
  }

  // A non-null client result inside the grace window is the normal path.
  // A null one means the wait itself already expired (timeoutMs <= graceMs), so
  // fall through and try the claim rather than reporting a missing completion.
  if (first.kind === 'client' && first.completion !== null) {
    return { winner: 'client', completion: first.completion }
  }

  // Never claim work on a turn the user already stopped, or too late to start the call.
  if (abortSignal?.aborted || toolStartWindowClosed(params.deadlineAt, Date.now())) {
    return { winner: 'client', completion: await clientWait }
  }

  const boundExecutionId = generateId()
  // The repository returns `row ?? null`, but with no `noUncheckedIndexedAccess`
  // the destructured row types as non-optional and the null collapses away.
  // It is genuinely null when the claim is lost, so widen it back — the same
  // reality `/api/workflows/[id]/execute` leans on for its `if (!boundToolCall)`.
  let claimed: Awaited<ReturnType<typeof claimWorkflowToolExecution>> | null = null
  try {
    claimed = await claimWorkflowToolExecution(toolCallId, boundExecutionId, 'sim')
  } catch (error) {
    // Losing the claim to an error is not a reason to run the workflow twice;
    // fall back to waiting on the browser exactly as before.
    logger.warn('Failed to claim workflow tool execution for server fallback', {
      toolCallId,
      workflowId,
      error: getSafeErrorDiagnostics(error),
    })
    return { winner: 'client', completion: await clientWait }
  }

  if (!claimed) {
    logger.info('Workflow tool already claimed by a client; continuing to wait', {
      toolCallId,
      workflowId,
    })
    return { winner: 'client', completion: await clientWait }
  }

  recordDegraded(CopilotDegradedReason.ClientPickupTimeout)
  logger.info('No client picked up workflow tool within grace; running it server-side', {
    toolCallId,
    workflowId,
    boundExecutionId,
    graceMs: effectiveGraceMs,
  })

  // Tear the waiter down BEFORE running in-process. The server path publishes
  // its own terminal confirmation on the same channel this waiter subscribes
  // to, so a live waiter would resolve with our own result and emit a second,
  // client-flavored tool result on top of it. Awaiting is what guarantees the
  // subscription is gone, not just signalled.
  cancelClientWait.abort()
  await clientWait

  return { winner: 'sim', signal: await runOnServer(boundExecutionId), boundExecutionId }
}
