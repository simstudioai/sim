import { describe, expect, it } from 'vitest'
import { projectOrganizationToolResult } from '@/ee/sim-search/application/organization-tool-result'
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

  it('does not blame the size of a result it cannot check for secrets', () => {
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: 'fixture-protected-value', encryptedValue: 'sealed' },
    ])
    registry.recordResolved('TOKEN', 'fixture-protected-value')
    expect(() =>
      projectOrganizationToolResult({ results: Array(100_001).fill(0) }, registry)
    ).toThrow(expect.objectContaining({ code: 'internal' }))
  })

  it('returns the same JSON with and without a secret to look for', () => {
    const value = {
      at: new Date('2026-06-01T09:00:00.000Z'),
      none: undefined,
      empty: null,
      list: [1, 'two', { three: true }],
    }
    const registry = new ResolvedSecretTraceRegistry([
      { name: 'TOKEN', plaintext: 'fixture-protected-value', encryptedValue: 'sealed' },
    ])
    registry.recordResolved('TOKEN', 'fixture-protected-value')
    for (const candidate of [new ResolvedSecretTraceRegistry(), registry])
      expect(projectOrganizationToolResult(value, candidate).text).toBe(JSON.stringify(value))
  })
})
