import { describe, expect, it } from 'vitest'
import { projectOrganizationToolResult } from '@/lib/knowledge/application/organization-tool-result'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

describe('projectOrganizationToolResult', () => {
  it('refuses a result over 1 MiB in bytes, not characters', () => {
    const registry = new ResolvedSecretTraceRegistry()
    const fits = { content: 'é'.repeat(500_000) }
    expect(projectOrganizationToolResult(fits, registry).value).toEqual(fits)
    expect(() => projectOrganizationToolResult({ content: 'é'.repeat(600_000) }, registry)).toThrow(
      expect.objectContaining({ code: 'payload_too_large' })
    )
  })
})
