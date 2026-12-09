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
})
