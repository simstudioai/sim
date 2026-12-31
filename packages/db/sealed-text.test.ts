import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('secret sealing without a usable ENCRYPTION_KEY', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('ENCRYPTION_KEY', 'z'.repeat(64))
  })

  it('stores writes as given and warns once with the reason, without failing', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { account: freshAccount } = await import('@sim/db/schema')
    const { reportSecretSealing } = await import('@sim/db/sealed-text')

    reportSecretSealing()
    expect(freshAccount.accessToken.mapToDriverValue('access-token')).toBe('access-token')
    reportSecretSealing()

    const lines = output.mock.calls.map((call) => call.join(' '))
    const sealingLines = lines.filter((line) => line.includes('Secret sealing'))
    expect(sealingLines).toHaveLength(1)
    expect(sealingLines[0]).toContain('WARN')
    expect(sealingLines[0]).toContain(
      'Secret sealing: disabled (ENCRYPTION_KEY is not a 64-character hex key)'
    )
  })
})
