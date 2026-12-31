import { describe, expect, it } from 'vitest'
import { getSafeErrorDiagnostics } from '@/lib/core/errors/diagnostics'

describe('getSafeErrorDiagnostics', () => {
  it('redacts and truncates structural fields without emitting message text', () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz1234567890'
    const error = Object.assign(new Error(`message contains ${secret}`), {
      name: `Bearer ${secret}`,
      code: `code-${'c'.repeat(200)}`,
      errno: `api_key: "${secret}"`,
      syscall: `Bearer ${secret}`,
      sessionId: secret,
      status: 503,
    })

    const diagnostics = getSafeErrorDiagnostics(error)

    expect(diagnostics).toEqual({
      name: expect.any(String),
      code: expect.any(String),
      errno: expect.any(String),
      syscall: expect.any(String),
      status: '503',
    })
    expect(diagnostics).not.toHaveProperty('message')
    expect(diagnostics).not.toHaveProperty('causeChain')
    expect(diagnostics).not.toHaveProperty('sessionId')
    for (const value of Object.values(diagnostics)) {
      expect(value).not.toContain(secret)
      expect(value?.length).toBeLessThanOrEqual(100)
    }
    expect(diagnostics.name).toContain('[REDACTED]')
    expect(diagnostics.errno).toContain('[REDACTED]')
    expect(diagnostics.syscall).toContain('[REDACTED]')
    expect(diagnostics.code).toHaveLength(100)
  })

  it('keeps numeric codes and statuses, which describeError drops', () => {
    // An MCP SDK error carries its JSON-RPC code as a number; a transport error its HTTP status.
    const rpc = Object.assign(new Error('Invalid params: secret text'), {
      name: 'McpError',
      code: -32602,
    })
    expect(getSafeErrorDiagnostics(rpc)).toMatchObject({ name: 'McpError', code: '-32602' })
    const http = new Error('Request failed', {
      cause: Object.assign(new Error('Unauthorized'), { status: 401 }),
    })
    expect(getSafeErrorDiagnostics(http).status).toBe('401')
    expect(getSafeErrorDiagnostics(Object.assign(new Error('x'), { statusCode: 502 })).status).toBe(
      '502'
    )
    expect(
      getSafeErrorDiagnostics(Object.assign(new Error('x'), { code: Number.NaN })).code
    ).toBeUndefined()
  })
})
