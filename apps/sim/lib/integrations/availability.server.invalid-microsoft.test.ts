import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterAll, describe, expect, it } from 'vitest'
import {
  getIntegrationAvailability,
  getOAuthServiceAvailability,
} from '@/lib/integrations/availability.server'

setEnv({
  MICROSOFT_CLIENT_ID: 'client',
  MICROSOFT_CLIENT_SECRET: 'secret',
  MICROSOFT_CLOUD: 'gcc-high',
  GOOGLE_CLIENT_ID: 'google-client',
  GOOGLE_CLIENT_SECRET: 'google-secret',
})
afterAll(resetEnvMock)

describe('OAuth service availability with invalid Microsoft settings', () => {
  it('offers no Microsoft service but keeps the others', () => {
    expect(
      getOAuthServiceAvailability([
        { providerId: 'outlook', authType: 'oauth' },
        { providerId: 'google-email', authType: 'oauth' },
      ])
    ).toEqual([
      { providerId: 'outlook', available: false },
      { providerId: 'google-email', available: true },
    ])
  })

  it('does not report Outlook ready in the integration catalog', () => {
    const outlook = getIntegrationAvailability().find((item) => item.type === 'outlook')
    expect(outlook?.state).not.toBe('ready')
  })
})
