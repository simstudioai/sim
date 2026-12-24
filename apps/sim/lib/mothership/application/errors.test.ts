import { trace } from '@opentelemetry/api'
import { describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE,
  messageForCopilotApplicationError,
} from '@/lib/mothership/application/errors'

describe('Copilot application error projection', () => {
  it('exposes only non-internal application errors', () => {
    expect(
      messageForCopilotApplicationError(new OrchestrationError('conflict', 'Name already exists'))
    ).toBe('Name already exists')
  })

  it('projects internal and unknown infrastructure failures to a generic retryable message', () => {
    expect(
      messageForCopilotApplicationError(
        new OrchestrationError('internal', 'select secret_column from workspace_files')
      )
    ).toBe(COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE)
    expect(messageForCopilotApplicationError(new Error('storage bucket credential rejected'))).toBe(
      COPILOT_APPLICATION_SYSTEM_ERROR_MESSAGE
    )
  })

  it('supports a caller-defined safe fallback without exposing the cause', () => {
    expect(
      messageForCopilotApplicationError(
        new Error('update workspace_files set content = raw'),
        'File operation failed. Please retry.'
      )
    ).toBe('File operation failed. Please retry.')
  })

  it('records the swallowed cause on the span without the query values a driver appends', () => {
    // A Drizzle failure ends its message with the bound values, which are customer data.
    const span = trace.getTracer('test').startSpan('test')
    const record = vi.spyOn(span, 'recordException')
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span)
    const failure = new Error(
      'Failed query: insert into workspace_files\nparams: secret-row-value,42',
      {
        cause: new Error('duplicate key value violates unique constraint'),
      }
    )
    messageForCopilotApplicationError(failure)
    const exception = record.mock.calls[0]?.[0]
    expect(exception).toBeInstanceOf(Error)
    if (!(exception instanceof Error)) return
    expect(exception.message).toContain('duplicate key value violates unique constraint')
    expect(`${exception.message}${exception.stack}`).not.toContain('secret-row-value')
  })
})
