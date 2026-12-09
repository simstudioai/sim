import { describe, expect, it } from 'vitest'
import {
  consentRequestNamesClient,
  OAUTH_API_READ_SCOPE,
  OAUTH_API_WRITE_SCOPE,
  oauthScopeSatisfies,
  SIM_CLI_CLIENT_ID,
  summarizeOAuthAccess,
  visibleOAuthScopes,
} from '@/lib/auth/oauth-provider'

describe('oauthScopeSatisfies', () => {
  it('keeps Search grants read-only and preserves existing API access to Search', () => {
    expect(oauthScopeSatisfies(['search:read'], 'search:read')).toBe(true)
    expect(oauthScopeSatisfies(['search:read'], 'api:read')).toBe(false)
    expect(oauthScopeSatisfies(['search:read'], 'api:write')).toBe(false)
    expect(oauthScopeSatisfies(['api:read'], 'search:read')).toBe(true)
    expect(oauthScopeSatisfies(['api:write'], 'search:read')).toBe(true)
    expect(summarizeOAuthAccess(['search:read'])).toBe(
      'Search documents and start private conversations'
    )
    expect(visibleOAuthScopes(['api:read', 'search:read'])).toEqual(['api:read'])
  })

  it('treats api:write as a superset of api:read, but never the reverse', () => {
    expect(oauthScopeSatisfies([OAUTH_API_WRITE_SCOPE], OAUTH_API_READ_SCOPE)).toBe(true)
    expect(oauthScopeSatisfies([OAUTH_API_READ_SCOPE], OAUTH_API_WRITE_SCOPE)).toBe(false)
    expect(oauthScopeSatisfies(['offline_access'], OAUTH_API_READ_SCOPE)).toBe(false)
  })
})

describe('consentRequestNamesClient', () => {
  it('matches the client the signed authorize query names', () => {
    expect(
      consentRequestNamesClient(
        `client_id=${SIM_CLI_CLIENT_ID}&scope=offline_access`,
        SIM_CLI_CLIENT_ID
      )
    ).toBe(true)
    expect(consentRequestNamesClient('client_id=partner-app', SIM_CLI_CLIENT_ID)).toBe(false)
  })

  /**
   * The gate must not be escapable by putting a decoy first: `get` answers with
   * the first occurrence, so a repeated parameter would otherwise let a consent
   * for the CLI skip the `cli.use` check.
   */
  it('matches a repeated client_id in any position', () => {
    expect(
      consentRequestNamesClient(
        `client_id=partner-app&client_id=${SIM_CLI_CLIENT_ID}`,
        SIM_CLI_CLIENT_ID
      )
    ).toBe(true)
  })

  it('answers false for a body that carries no query at all', () => {
    expect(consentRequestNamesClient(undefined, SIM_CLI_CLIENT_ID)).toBe(false)
    expect(consentRequestNamesClient({ client_id: SIM_CLI_CLIENT_ID }, SIM_CLI_CLIENT_ID)).toBe(
      false
    )
  })
})
