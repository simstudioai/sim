import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { describe, expect, it } from 'vitest'
import { refuseResolvedSecretProjection } from '@/executor/utils/resolved-secret-projection-refusal'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

const mockLogger = getMockLogger('ResolvedSecretProjectionRefusal')

const scope = { userId: 'user-1', workspaceId: 'workspace-1' }

function refusalRecords() {
  return mockLogger.error.mock.calls.filter(
    ([message]) => message === 'Resolved secret projection refused'
  )
}

describe('refuseResolvedSecretProjection', () => {
  it('records no secret material', () => {
    const registry = new ResolvedSecretTraceRegistry(
      [{ name: 'API_KEY', plaintext: 'super-secret-value', encryptedValue: 'encrypted' }],
      scope
    )
    registry.recordResolved('API_KEY', 'super-secret-value')
    registry.markIncomplete('projection-mismatch')

    expect(() =>
      refuseResolvedSecretProjection({
        site: 'agent.coreModelInput',
        message: 'Agent model input could not be safely projected',
        registry,
      })
    ).toThrow()

    const logged = JSON.stringify(refusalRecords())
    expect(logged).not.toContain('super-secret-value')
    expect(logged).not.toContain('API_KEY')
  })
})
