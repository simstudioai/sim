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

  it.each([
    { cause: new Error('duplicate key value violates unique constraint') },
    { cause: undefined },
  ])(
    'records the swallowed failure on the span without the query values a driver appends',
    ({ cause }) => {
      // A Drizzle failure ends its message with the bound values, which are customer data; one that
      // looks like a stack frame must not end the redaction early.
      const span = trace.getTracer('test').startSpan('test')
      const record = vi.spyOn(span, 'recordException')
      const active = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span)
      const failure = new Error(
        'Failed query: insert into workspace_files\nparams: 42,\n    at secret-row-value',
        { cause }
      )
      messageForCopilotApplicationError(failure)
      active.mockRestore()
      const exception = record.mock.calls[0]?.[0]
      expect(exception).toBeInstanceOf(Error)
      if (!(exception instanceof Error)) return
      expect(exception.message).toContain('Failed query: insert into workspace_files')
      if (cause) expect(exception.message).toContain(cause.message)
      expect(`${exception.message}${exception.stack}`).not.toContain('secret-row-value')
    }
  )

  it.each([
    {
      message: 'invalid input syntax for type uuid: "secret-row-value"',
      fields: { code: '22P02' },
      described: 'PostgresError 22P02',
    },
    {
      message: 'duplicate key value violates unique constraint, key (name)=(secret-row-value)',
      fields: { code: '23505', constraint_name: 'workspace_files_name_unique' },
      described: 'PostgresError 23505 (workspace_files_name_unique)',
    },
  ])(
    'records a Postgres cause by its SQLSTATE, not the value its message quotes',
    ({ message, fields, described }) => {
      const span = trace.getTracer('test').startSpan('test')
      const record = vi.spyOn(span, 'recordException')
      const active = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(span)
      const cause = Object.assign(new Error(message), {
        name: 'PostgresError',
        severity: 'ERROR',
        ...fields,
      })
      messageForCopilotApplicationError(
        new Error('Failed query: select * from workspace_files where id = $1', { cause })
      )
      active.mockRestore()
      const exception = record.mock.calls[0]?.[0]
      expect(exception).toBeInstanceOf(Error)
      if (!(exception instanceof Error)) return
      expect(exception.message).toContain(described)
      expect(`${exception.message}${exception.stack}`).not.toContain('secret-row-value')
    }
  )
})
