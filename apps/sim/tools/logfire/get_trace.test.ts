import { describe, expect, it } from 'vitest'
import { logfireGetTraceTool } from '@/tools/logfire/get_trace'

const baseParams = {
  apiKey: 'test-read-token',
  traceId: '0123456789abcdef0123456789abcdef',
}

describe('logfireGetTraceTool request', () => {
  it('escapes a trace id so it cannot break out of the literal', () => {
    const body = logfireGetTraceTool.request.body?.({
      ...baseParams,
      traceId: "abc' OR 1=1 --",
    }) as Record<string, unknown>

    expect(String(body.sql)).toContain("trace_id = 'abc'' OR 1=1 --'")
    expect(String(body.sql)).not.toContain("'abc' OR 1=1")
  })
})
