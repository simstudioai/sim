/**
 * @vitest-environment node
 */
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { buildConnectorProviders } from '@/lib/auth/connectors/providers'

describe('a mistyped Microsoft cloud', () => {
  afterEach(resetEnvMock)

  it('leaves other connections working when no Microsoft client is configured', () => {
    setEnv({
      NEXT_PUBLIC_APP_URL: 'https://sim.example.com',
      MICROSOFT_CLIENT_ID: undefined,
      MICROSOFT_CLIENT_SECRET: undefined,
      MICROSOFT_CLOUD: 'gcc-high',
    })
    expect(() => buildConnectorProviders()).not.toThrow()
  })

  it('fails loudly once a Microsoft client is configured', () => {
    setEnv({
      NEXT_PUBLIC_APP_URL: 'https://sim.example.com',
      MICROSOFT_CLIENT_ID: 'client',
      MICROSOFT_CLIENT_SECRET: 'secret',
      MICROSOFT_CLOUD: 'gcc-high',
    })
    expect(() => buildConnectorProviders()).toThrow('MICROSOFT_CLOUD must be one of')
  })
})
