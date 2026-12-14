/**
 * @vitest-environment node
 */
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, describe, expect, it } from 'vitest'
import { microsoftGraphUrl, microsoftOAuthEndpoints } from '@/lib/credentials/microsoft-endpoints'

describe('Microsoft deployment endpoints', () => {
  afterEach(resetEnvMock)

  it('keeps the global multi-tenant endpoints when nothing is configured', () => {
    setEnv({ MICROSOFT_CLOUD: undefined, MICROSOFT_TENANT_ID: undefined })
    expect(microsoftOAuthEndpoints('common')).toEqual({
      authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    })
    expect(microsoftGraphUrl('/v1.0/me')).toBe('https://graph.microsoft.com/v1.0/me')
  })

  it('signs a GCC High single-tenant app in at its tenant and calls the US Government Graph', () => {
    setEnv({ MICROSOFT_CLOUD: 'usgov', MICROSOFT_TENANT_ID: 'contoso.onmicrosoft.us' })
    expect(microsoftOAuthEndpoints('organizations').tokenUrl).toBe(
      'https://login.microsoftonline.us/contoso.onmicrosoft.us/oauth2/v2.0/token'
    )
    expect(microsoftGraphUrl('/v1.0/me')).toBe('https://graph.microsoft.us/v1.0/me')
  })

  it('uses the DoD Graph for a DoD tenant', () => {
    setEnv({ MICROSOFT_CLOUD: 'usgov_dod', MICROSOFT_TENANT_ID: undefined })
    expect(microsoftGraphUrl('/v1.0/me')).toBe('https://dod-graph.microsoft.us/v1.0/me')
  })

  it('refuses an unknown cloud or a tenant that is neither a GUID nor a domain', () => {
    setEnv({ MICROSOFT_CLOUD: 'gcc-high', MICROSOFT_TENANT_ID: undefined })
    expect(() => microsoftGraphUrl('/v1.0/me')).toThrow('MICROSOFT_CLOUD must be one of')
    setEnv({ MICROSOFT_CLOUD: undefined, MICROSOFT_TENANT_ID: 'common/../evil' })
    expect(() => microsoftOAuthEndpoints('common')).toThrow('MICROSOFT_TENANT_ID must be')
  })
})
