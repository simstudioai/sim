import { getTimeoutErrorMessage } from '@/lib/core/execution-limits'
import {
  EXECUTION_MEMORY_LIMIT_ERROR,
  isMemoryLimitAbortReason,
} from '@/lib/core/execution-limits/memory'

export interface WorkflowCellResult {
  success: boolean
  status?: string
  error?: string
}

export interface WorkflowCellTerminalResult {
  status: 'completed' | 'error' | 'cancelled'
  error: string | null
}

/**
 * Preserves user cancellation as a distinct cell outcome while keeping an
 * execution-deadline or memory-guard abort classified as an error.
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

  return {
    status: 'error',
    error: result.error ?? 'Workflow execution failed',
  }
}
