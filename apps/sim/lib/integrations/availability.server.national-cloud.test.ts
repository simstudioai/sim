import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterAll, describe, expect, it } from 'vitest'
import { getOAuthServiceAvailability } from '@/lib/integrations/availability.server'

setEnv({
  MICROSOFT_CLIENT_ID: 'gov-client',
  MICROSOFT_CLIENT_SECRET: 'gov-secret',
  MICROSOFT_CLOUD: 'usgov',
})
afterAll(resetEnvMock)

describe('OAuth service availability in a national cloud', () => {
  it('offers Graph services but not the global-only Power BI and Dataverse', () => {
    expect(
      getOAuthServiceAvailability([
        { providerId: 'outlook', authType: 'oauth' },
        { providerId: 'microsoft-powerbi', authType: 'oauth' },
        { providerId: 'microsoft-dataverse', authType: 'oauth' },
      ])
    ).toEqual([
      { providerId: 'outlook', available: true },
      { providerId: 'microsoft-powerbi', available: false },
      { providerId: 'microsoft-dataverse', available: false },
    ])
  })
})
