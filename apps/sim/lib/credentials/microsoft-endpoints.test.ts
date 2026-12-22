/**
 * @vitest-environment node
 */
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { microsoft } from 'better-auth/social-providers'
import { afterEach, describe, expect, it } from 'vitest'
import {
  getDeploymentMicrosoftCloud,
  isMicrosoftSignInLimitedToOwnTenant,
  microsoftGraphUrl,
  microsoftOAuthEndpoints,
  microsoftSignInProviderOptions,
} from '@/lib/credentials/microsoft-endpoints'

const TENANT_GUID = '11111111-2222-3333-4444-555555555555'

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

  it.each([
    [TENANT_GUID, true],
    ['contoso.onmicrosoft.com', true],
    [undefined, false],
    ['common', false],
    ['organizations', false],
    ['consumers', false],
    /** Every personal Microsoft account lives in this tenant, under these domains. */
    ['9188040D-6C67-4C5B-B112-36A304B66DAD', false],
    ['outlook.com', false],
    ['Hotmail.co.uk', false],
    ['live.com', false],
    ['msn.com', false],
    ['outlook.onmicrosoft.com', true],
    ['live.contoso.com', true],
  ])('treats sign-in at tenant %s as limited to the operator’s own: %s', (tenant, own) => {
    setEnv({ MICROSOFT_CLOUD: undefined, MICROSOFT_TENANT_ID: tenant })
    expect(isMicrosoftSignInLimitedToOwnTenant()).toBe(own)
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

  describe('Sign in with Microsoft', () => {
    async function signInUrl(): Promise<URL> {
      return microsoft({
        clientId: 'client-1',
        clientSecret: 'secret-1',
        ...(microsoftSignInProviderOptions() ?? {}),
      }).createAuthorizationURL({
        state: 'state-1',
        codeVerifier: 'verifier-1'.repeat(5),
        redirectURI: 'https://sim.example.com/api/auth/callback/microsoft',
      })
    }

    it('keeps Better Auth’s own global /common defaults when nothing is configured', async () => {
      setEnv({ MICROSOFT_CLOUD: undefined, MICROSOFT_TENANT_ID: undefined })
      expect(microsoftSignInProviderOptions()).toEqual({})
      expect((await signInUrl()).href).toMatch(
        /^https:\/\/login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/authorize\?/
      )
    })

    it('signs in at a single tenant in the global cloud', async () => {
      setEnv({ MICROSOFT_CLOUD: undefined, MICROSOFT_TENANT_ID: TENANT_GUID })
      expect((await signInUrl()).href).toMatch(
        new RegExp(
          `^https://login\\.microsoftonline\\.com/${TENANT_GUID}/oauth2/v2\\.0/authorize\\?`
        )
      )
    })

    it('offers no Microsoft sign-in outside the global cloud', () => {
      setEnv({ MICROSOFT_CLOUD: 'usgov', MICROSOFT_TENANT_ID: TENANT_GUID })
      expect(microsoftSignInProviderOptions()).toBeNull()
    })
  })

  it('keeps resolving the cloud for app credentials when only the tenant setting is invalid', () => {
    setEnv({ MICROSOFT_CLOUD: 'usgov', MICROSOFT_TENANT_ID: 'not a tenant' })
    expect(getDeploymentMicrosoftCloud()).toBe('usgov')
    expect(() => microsoftOAuthEndpoints('common')).toThrow('MICROSOFT_TENANT_ID must be')
  })
})
