import { toError } from '@sim/utils/errors'
import { RUN_FAILED_REASON } from '@/lib/core/async-jobs/readable-error'
import { getTimeoutErrorMessage } from '@/lib/core/execution-limits'
import {
  EXECUTION_MEMORY_LIMIT_ERROR,
  isMemoryLimitAbortReason,
} from '@/lib/core/execution-limits/memory'
import { blockErrorPrefix, hasExecutionResult } from '@/executor/utils/errors'
import { projectResolvedSecretDiagnosticContent } from '@/executor/utils/resolved-secret-content-projection'
import {
  type ResolvedSecretTraceProvenanceV1,
  ResolvedSecretTraceRegistry,
} from '@/executor/utils/resolved-secret-trace-registry'

/** Stands in for a block's error whose secret values cannot all be named. */
export const BLOCK_FAILED_REASON = 'The block failed. Open the run log for details.'
/** Stands in for an error saving a finished run's result, whose text can repeat that result. */
export const RUN_RESULT_NOT_SAVED_REASON =
  'The run finished, but its output could not be saved to the row.'

export interface WorkflowCellResult {
  success: boolean
  status?: string
}

export interface WorkflowCellTerminalResult {
  status: 'completed' | 'error' | 'cancelled'
  error: string | null
}

/** Why a cell run's attempt stopped, as its timeout controller reports it. */
interface WorkflowCellStop {
  timedOut: boolean
  timeoutMs?: number
  stopReason?: unknown
}

/**
 * Where a cell run was when it threw: before the workflow run started, during it, or after it
 * returned, while its result was being saved.
 */
export type WorkflowCellRunStage = 'starting' | 'running' | 'saving'

/**
 * Preserves user cancellation as a distinct cell outcome while keeping an
 * execution-deadline or memory-guard abort classified as an error. Any other
 * failure reads as a fixed reason: nothing vouches for the text of a run's
 * returned error, which can repeat a value the run resolved from a secret.
 */
export function classifyWorkflowCellTerminalResult(
  result: WorkflowCellResult,
  stop: WorkflowCellStop
): WorkflowCellTerminalResult {
  if (result.success) return { status: 'completed', error: null }

  if (result.status === 'cancelled') {
    if (stop.timedOut) {
      return {
        status: 'error',
        error: getTimeoutErrorMessage(stop.timeoutMs),
      }
    }
    if (isMemoryLimitAbortReason(stop.stopReason)) {
      return { status: 'error', error: EXECUTION_MEMORY_LIMIT_ERROR }
    }
    return { status: 'cancelled', error: 'Cancelled' }
  }

  return { status: 'error', error: RUN_FAILED_REASON }
}

/**
 * Replaces each value in `text` that its block resolved from a secret with the secret's name, as
 * `{{NAME}}`. `provenance` is the block's encrypted record of those values. When it is missing,
 * incomplete or cannot be decrypted, the values cannot be found, so `withheld` stands in for the
 * whole text.
 */
async function nameResolvedSecrets(
  text: string,
  provenance: ResolvedSecretTraceProvenanceV1 | undefined,
  withheld: string
): Promise<string> {
  if (!provenance) return withheld
  try {
    const registry = new ResolvedSecretTraceRegistry([], provenance.scope)
    await registry.importProvenance(provenance, { trusted: true, origin: 'tableCell.runError' })
    const projection = projectResolvedSecretDiagnosticContent(text, registry)
    return projection.safe && typeof projection.value === 'string' ? projection.value : withheld
  } catch {
    return withheld
  }
}

/**
 * A failed block's error as the cell stores it. `provenance` is the display provenance the block's
 * completion callback carries, which covers exactly the output that holds this error.
 */
export function readableBlockError(
  error: string,
  provenance: ResolvedSecretTraceProvenanceV1 | undefined
): Promise<string> {
  return nameResolvedSecrets(error, provenance, BLOCK_FAILED_REASON)
}

/**
 * A block's failure as the run throws it: `<block name>: <block error>`, carrying the run's block
 * logs. The latest unhandled failed log of the same node whose recorded error completes that text
 * is the block that threw, and its display provenance covers the text, which is kept with the
 * block's secret values named. Any other throw reads as {@link RUN_FAILED_REASON}.
 */
async function readableBlockFailure(error: unknown): Promise<string> {
  if (!hasExecutionResult(error)) return RUN_FAILED_REASON
  const { blockName, nodeId } = error as { blockName?: unknown; nodeId?: unknown }
  if (typeof blockName !== 'string') return RUN_FAILED_REASON
  const logs = error.executionResult.logs ?? []
  for (let index = logs.length - 1; index >= 0; index--) {
    const log = logs[index]
    if (
      !log.success &&
      log.errorHandled !== true &&
      (typeof nodeId !== 'string' || log.blockId === nodeId) &&
      typeof log.error === 'string' &&
      error.message === `${blockErrorPrefix(blockName)}${log.error}`
    ) {
      return nameResolvedSecrets(
        error.message,
        log.displayResolvedSecretTraceProvenance,
        RUN_FAILED_REASON
      )
    }
  }
  return RUN_FAILED_REASON
}

/**
 * What a cell shows for an error thrown out of its run. A deadline or memory stop reads as itself,
 * as it does when the run returns. An error before the run starts keeps its text: nothing has been
 * resolved from a secret yet, and there is no run log to open. During the run, only a block's own
 * failure keeps its text, with its secret values named. After the run returns, the error is from
 * saving its result, whose text can repeat that result.
 */
export async function readableCellRunError(
  error: unknown,
  stage: WorkflowCellRunStage,
  stop: WorkflowCellStop
): Promise<string> {
  if (stop.timedOut) return getTimeoutErrorMessage(stop.timeoutMs)
  if (isMemoryLimitAbortReason(stop.stopReason)) return EXECUTION_MEMORY_LIMIT_ERROR
  if (stage === 'starting') return toError(error).message
  if (stage === 'saving') return RUN_RESULT_NOT_SAVED_REASON
  return readableBlockFailure(error)
}
