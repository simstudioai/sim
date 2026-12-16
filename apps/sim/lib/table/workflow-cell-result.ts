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

export interface WorkflowCellResult {
  success: boolean
  status?: string
}

export interface WorkflowCellTerminalResult {
  status: 'completed' | 'error' | 'cancelled'
  error: string | null
}

/**
 * Preserves user cancellation as a distinct cell outcome while keeping an
 * execution-deadline or memory-guard abort classified as an error. Any other
 * failure reads as a fixed reason: nothing vouches for the text of a run's
 * returned error, which can repeat a value the run resolved from a secret.
 */
export function classifyWorkflowCellTerminalResult(
  result: WorkflowCellResult,
  stop: { timedOut: boolean; timeoutMs?: number; stopReason?: unknown }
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
 * What a cell shows for an error its workflow run threw. A block's failure reaches here as
 * `<block name>: <block error>`, and the run attaches the failed block's log, whose display
 * provenance covers that error: the text is kept with the block's secret values named. The latest
 * unhandled failure whose recorded error matches is the block that threw. Any other throw, or one
 * whose text is not exactly what such a block recorded, reads as {@link RUN_FAILED_REASON}.
 */
export async function readableCellRunError(error: unknown): Promise<string> {
  if (!hasExecutionResult(error)) return RUN_FAILED_REASON
  const { blockName } = error as { blockName?: unknown }
  if (typeof blockName !== 'string') return RUN_FAILED_REASON
  const logs = error.executionResult.logs ?? []
  for (let index = logs.length - 1; index >= 0; index--) {
    const log = logs[index]
    if (
      !log.success &&
      log.errorHandled !== true &&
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
