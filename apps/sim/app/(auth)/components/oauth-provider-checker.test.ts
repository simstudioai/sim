import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { getOAuthProviderStatus } from '@/app/(auth)/components/oauth-provider-checker'

describe('getOAuthProviderStatus', () => {
  afterEach(resetEnvMock)

  it('offers Sign in with Microsoft in the global cloud and hides it in a national cloud', async () => {
    setEnv({
      MICROSOFT_CLIENT_ID: 'client',
      MICROSOFT_CLIENT_SECRET: 'secret',
      MICROSOFT_CLOUD: undefined,
    })
    expect((await getOAuthProviderStatus()).microsoftAvailable).toBe(true)
    setEnv({ MICROSOFT_CLOUD: 'usgov' })
    expect((await getOAuthProviderStatus()).microsoftAvailable).toBe(false)
  })
})
