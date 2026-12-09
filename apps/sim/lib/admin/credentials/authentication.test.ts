/**
 * @vitest-environment node
 */
import { envMockFns, resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The global setup stubs getBaseUrl; exercise the real runtime read instead.
vi.unmock('@/lib/core/utils/urls')

import { adminCredentialAudience } from '@/lib/admin/credentials/authentication'

const { getEnv: mockGetEnv } = envMockFns

function runOn(appUrl: string | undefined) {
  mockGetEnv.mockImplementation((name) => (name === 'NEXT_PUBLIC_APP_URL' ? appUrl : undefined))
}

describe('adminCredentialAudience', () => {
  beforeEach(() => {
    // What a deployed image carries in `env`: the Dockerfile's build-time placeholder.
    setEnv({ NEXT_PUBLIC_APP_URL: 'http://localhost:3000' })
  })

  afterEach(resetEnvMock)

  it('uses the origin the deployment runs on, not the build-time placeholder', () => {
    runOn('https://staging.sim.example/')
    expect(adminCredentialAudience()).toBe('https://staging.sim.example')
  })

  it('reduces a configured URL to its origin', () => {
    runOn('https://www.sim.example/app')
    expect(adminCredentialAudience()).toBe('https://www.sim.example')
  })

  it('fails closed when the deployment has no public URL', () => {
    runOn(undefined)
    expect(() => adminCredentialAudience()).toThrow()
  })
})
