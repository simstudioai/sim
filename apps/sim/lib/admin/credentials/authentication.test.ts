/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { runtimeEnv } = vi.hoisted(() => ({ runtimeEnv: { appUrl: '' } }))

vi.mock('@sim/db', () => ({ db: {} }))
// The global setup stubs getBaseUrl; exercise the real runtime read instead.
vi.unmock('@/lib/core/utils/urls')
vi.mock('@/lib/core/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env')>()
  return {
    ...actual,
    // What a deployed image carries: the Dockerfile's build-time placeholder.
    env: { ...actual.env, NEXT_PUBLIC_APP_URL: 'http://localhost:3000' },
    getEnv: (name: string) =>
      name === 'NEXT_PUBLIC_APP_URL' ? runtimeEnv.appUrl : actual.getEnv(name),
  }
})

import { adminCredentialAudience } from '@/lib/admin/credentials/authentication'

describe('adminCredentialAudience', () => {
  beforeEach(() => {
    runtimeEnv.appUrl = ''
  })

  it('uses the origin the deployment runs on, not the build-time placeholder', () => {
    runtimeEnv.appUrl = 'https://staging.sim.example/'
    expect(adminCredentialAudience()).toBe('https://staging.sim.example')
  })

  it('reduces a configured URL to its origin', () => {
    runtimeEnv.appUrl = 'https://www.sim.example/app'
    expect(adminCredentialAudience()).toBe('https://www.sim.example')
  })

  it('fails closed when the deployment has no public URL', () => {
    expect(() => adminCredentialAudience()).toThrow()
  })
})
