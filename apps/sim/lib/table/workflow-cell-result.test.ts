import { describe, expect, it } from 'vitest'
import { classifyWorkflowCellTerminalResult } from '@/lib/table/workflow-cell-result'

describe('classifyWorkflowCellTerminalResult', () => {
  it('preserves a non-timeout cancellation as cancelled', () => {
    expect(
      classifyWorkflowCellTerminalResult(
        { success: false, status: 'cancelled' },
        { timedOut: false }
      )
    ).toEqual({ status: 'cancelled', error: 'Cancelled' })
  })

  it('classifies a deadline cancellation as an error', () => {
    expect(
      classifyWorkflowCellTerminalResult(
        { success: false, status: 'cancelled' },
        { timedOut: true, timeoutMs: 5_000 }
      )
    ).toEqual({ status: 'error', error: 'Execution timed out after 5 seconds' })
  })

  it('classifies a memory-guard stop as an error with the memory message', () => {
    expect(
      classifyWorkflowCellTerminalResult(
        { success: false, status: 'cancelled' },
        { timedOut: false, stopReason: new DOMException('memory_limit', 'AbortError') }
      )
    ).toEqual({ status: 'error', error: 'This run used too much memory and was stopped' })
  })
})
