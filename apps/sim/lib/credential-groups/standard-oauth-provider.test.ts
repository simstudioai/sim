import { createHash } from 'node:crypto'
import { networkConfigMock, networkConfigMockFns } from '@sim/testing/mocks/network-config.mock'
import { resetUrlsMock, urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CredentialGroupOAuthContext } from '@/lib/credential-groups/enrollments'
import type { CredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import { OAuthIdentityVerificationError } from '@/lib/oauth/identity-error'

const { connectorState, mockGetToken, mockVerifyIdentity } = vi.hoisted(() => ({
  connectorState: { builtInExchange: false, jiraOptionalScopes: [] as string[] },
  mockGetToken: vi.fn(),
  mockVerifyIdentity: vi.fn(),
}))

vi.mock('@/lib/core/network/config.server', () => networkConfigMock)

vi.mock('@/lib/auth/connectors/managed-oauth', () => ({
  getManagedOAuthConnectorProviderConfig: (providerId: string) => {
    if (providerId === 'google-calendar') {
      return {
        providerId,
        clientId: 'client-1',
        clientSecret: 'secret-1',
        authorizationUrl: 'https://accounts.example.com/authorize',
        tokenUrl: 'https://accounts.example.com/token',
        redirectURI: 'https://sim.example.com/api/auth/oauth2/callback/google-calendar',
        accessType: 'offline',
        scopes: ['calendar.read', 'profile'],
        getToken: connectorState.builtInExchange ? undefined : mockGetToken,
        managedOAuth: {
          additionalScopes: ['openid'],
          requiresRefreshToken: true,
          pkce: true,
          nonceVerification: 'id_token',
          prompt: 'consent select_account',
          authorizationUrlParams: { include_granted_scopes: 'false' },
          getAuthorizationAppId: (clientId: string) => `google:${clientId}`,
          verifyIdentity: mockVerifyIdentity,
          hasRequiredScopes: (granted: string[], required: string[]) =>
            required.every((scope) => granted.includes(scope)),
          isTerminalRefreshError: (errorCode: string | undefined) => errorCode === 'invalid_grant',
        },
      }
    }
    if (providerId === 'jira') {
      return {
        providerId,
        clientId: 'jira-client-1',
        clientSecret: 'jira-secret-1',
        authorizationUrl: 'https://auth.atlassian.com/authorize',
        tokenUrl: 'https://auth.atlassian.com/oauth/token',
        redirectURI: 'https://sim.example.com/api/auth/oauth2/callback/jira',
        scopes: [
          'read:me',
          'read:jira-work',
          'offline_access',
          ...connectorState.jiraOptionalScopes,
        ],
        responseType: 'code',
        authentication: 'basic',
        prompt: 'consent',
        authorizationUrlParams: { audience: 'api.atlassian.com' },
        getToken: mockGetToken,
        managedOAuth: {
          additionalScopes: [],
          requiresRefreshToken: true,
          pkce: false,
          nonceVerification: 'state_only',
          prompt: 'consent',
          authorizationUrlParams: { audience: 'api.atlassian.com' },
          getAuthorizationAppId: (clientId: string) => `jira:${clientId}`,
          verifyIdentity: mockVerifyIdentity,
          hasRequiredScopes: (granted: string[], required: string[]) =>
            required.every((scope) => granted.includes(scope)),
          isTerminalRefreshError: (errorCode: string | undefined) => errorCode === 'invalid_grant',
        },
      }
    }
    return undefined
  },
}))

import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { asOrchestrationError, statusForOrchestrationError } from '@/lib/core/orchestration/types'
import { createStandardOAuthCredentialGroupProviderAdapter } from '@/lib/credential-groups/standard-oauth-provider'

urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.example.com')
afterAll(resetUrlsMock)

const adapter = createStandardOAuthCredentialGroupProviderAdapter('google-calendar')
const jiraAdapter = createStandardOAuthCredentialGroupProviderAdapter('jira')

function buildContext(): CredentialGroupOAuthContext {
  return {
    enrollmentId: 'enrollment-1',
    credentialGroupId: 'group-1',
    credentialGroupName: 'Credential Group',
    workspaceId: 'workspace-1',
    workspaceName: 'Workspace',
    workspaceOwnerId: 'owner-1',
    email: 'person@example.com',
    enrollmentStatus: 'in_progress',
    option: {
      id: 'option-1',
      provider: 'google-calendar',
      label: 'Google Calendar',
      authorizationAppId: 'google:client-1',
      requiredScopes: ['calendar.read', 'profile', 'openid'],
      scopeVersion: 1,
      required: true,
      status: 'active',
    },
    options: [],
  }
}

function buildAttempt(scopeVersion: number): CredentialGroupOAuthAttempt {
  return {
    workspaceId: 'workspace-1',
    email: 'person@example.com',
    state: 'state-1',
    provider: 'google-calendar',
    nonceHash: createHash('sha256').update('nonce-1').digest('hex'),
    enrollmentId: 'enrollment-1',
    credentialGroupId: 'group-1',
    optionId: 'option-1',
    authorizationAppId: 'google:client-1',
    scopeVersion,
    requiredScopes: ['calendar.read', 'profile', 'openid'],
    redirectUri: 'https://sim.example.com/api/auth/oauth2/callback/google-calendar',
    codeVerifier: 'verifier-1',
    invitationToken: 'invitation-1',
    createdAt: Date.now(),
  }
}

async function exchange() {
  const context = buildContext()
  const policy = await adapter.getPolicy(context.option, {
    workspaceId: context.workspaceId,
    credentialGroupId: context.credentialGroupId,
  })
  return adapter.exchangeAndVerify({
    context,
    attempt: buildAttempt(policy.scopeVersion),
    code: 'code-1',
    policy,
  })
}

describe('standard OAuth Credential Group provider', () => {
  afterEach(() => {
    connectorState.builtInExchange = false
    networkConfigMockFns.mockIsOutboundRoutingEnabled.mockReturnValue(false)
    networkConfigMockFns.mockResolveOutboundRoute.mockResolvedValue({ kind: 'direct' })
  })

  beforeEach(() => {
    mockGetToken.mockResolvedValue({
      tokenType: 'Bearer',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      accessTokenExpiresAt: new Date('2026-08-14T01:00:00Z'),
    })
    mockVerifyIdentity.mockResolvedValue({
      providerSubjectId: 'google-sub-1',
      providerTenantId: 'example.com',
      email: 'person@example.com',
      emailVerified: true,
      displayName: 'Person',
      avatarUrl: 'https://example.com/avatar.png',
      nonce: 'nonce-1',
      grantedScopes: ['calendar.read', 'profile', 'openid'],
    })
  })

  it('builds authorization from the existing connector configuration', async () => {
    const context = buildContext()
    const policy = await adapter.getPolicy(context.option, {
      workspaceId: context.workspaceId,
      credentialGroupId: context.credentialGroupId,
    })
    const prepared = await adapter.prepareAuthorization(context, policy)
    const authorizationUrl = new URL(
      await prepared.buildAuthorizationUrl({ state: 'state-1', nonce: 'nonce-1' })
    )

    expect(policy).toMatchObject({
      provider: 'google-calendar',
      providerId: 'google-calendar',
      authorizationAppId: 'google:client-1',
      requiredScopes: ['calendar.read', 'profile', 'openid'],
    })
    expect(prepared.codeVerifier).toHaveLength(86)
    expect(prepared.redirectUri).toBe(
      'https://sim.example.com/api/auth/oauth2/callback/google-calendar'
    )
    expect(authorizationUrl.origin).toBe('https://accounts.example.com')
    expect(authorizationUrl.searchParams.get('client_id')).toBe('client-1')
    expect(authorizationUrl.searchParams.get('state')).toBe('state-1')
    expect(authorizationUrl.searchParams.get('nonce')).toBe('nonce-1')
    expect(authorizationUrl.searchParams.has('login_hint')).toBe(false)
    expect(authorizationUrl.searchParams.get('prompt')).toBe('consent select_account')
    expect(authorizationUrl.searchParams.get('include_granted_scopes')).toBe('false')
    expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('accepts a different provider email for the enrolled person', async () => {
    mockVerifyIdentity.mockResolvedValueOnce({
      providerSubjectId: 'google-sub-2',
      providerTenantId: null,
      email: ' Other@Example.com ',
      emailVerified: true,
      nonce: 'nonce-1',
      grantedScopes: ['calendar.read', 'profile', 'openid'],
    })
    await expect(exchange()).resolves.toMatchObject({
      providerSubjectId: 'google-sub-2',
      displayName: 'other@example.com',
      metadata: { email: 'other@example.com' },
    })
  })

  it.each([
    { name: 'an unverified email', identity: { emailVerified: false }, statusCode: 502 },
    { name: 'a mismatched nonce', identity: { nonce: 'wrong-nonce' }, statusCode: 502 },
    { name: 'a missing nonce', identity: { nonce: undefined }, statusCode: 502 },
    { name: 'missing permissions', identity: { grantedScopes: ['openid'] }, statusCode: 403 },
  ])('still rejects $name when connecting a different email', async ({ identity, statusCode }) => {
    mockVerifyIdentity.mockResolvedValueOnce({
      providerSubjectId: 'google-sub-2',
      providerTenantId: null,
      email: 'other@example.com',
      emailVerified: true,
      nonce: 'nonce-1',
      grantedScopes: ['calendar.read', 'profile', 'openid'],
      ...identity,
    })
    await expect(exchange()).rejects.toMatchObject({ statusCode })
  })

  it('preserves safe identity diagnostics through managed authorization', async () => {
    const failure = new OAuthIdentityVerificationError('email_access_denied', 'emails', 403)
    mockVerifyIdentity.mockRejectedValueOnce(failure)
    await expect(exchange()).rejects.toMatchObject({
      name: 'CredentialGroupOAuthError',
      statusCode: 502,
      identityFailure: failure,
    })
  })

  it('classifies an egress outage during identity verification as unavailable, not an invalid identity', async () => {
    mockVerifyIdentity.mockRejectedValueOnce(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))
    const failure = await exchange().catch((error: unknown) => error)
    expect(statusForOrchestrationError(asOrchestrationError(failure)?.code)).toBe(503)
  })

  it('uses the existing Atlassian callback and state-bound identity verification', async () => {
    const requiredScopes = ['read:me', 'read:jira-work', 'offline_access']
    const context: CredentialGroupOAuthContext = {
      ...buildContext(),
      option: {
        ...buildContext().option,
        provider: 'jira',
        label: 'Jira',
        authorizationAppId: 'jira:jira-client-1',
        requiredScopes,
      },
    }
    const policy = await jiraAdapter.getPolicy(context.option, {
      workspaceId: context.workspaceId,
      credentialGroupId: context.credentialGroupId,
    })
    const prepared = await jiraAdapter.prepareAuthorization(context, policy)
    const authorizationUrl = new URL(
      await prepared.buildAuthorizationUrl({ state: 'cg_state-1', nonce: 'nonce-ignored' })
    )

    expect(prepared.redirectUri).toBe('https://sim.example.com/api/auth/oauth2/callback/jira')
    expect(prepared.codeVerifier).toBeUndefined()
    expect(authorizationUrl.searchParams.get('audience')).toBe('api.atlassian.com')
    expect(authorizationUrl.searchParams.has('nonce')).toBe(false)
    expect(authorizationUrl.searchParams.has('login_hint')).toBe(false)
    expect(authorizationUrl.searchParams.has('code_challenge')).toBe(false)

    mockVerifyIdentity.mockResolvedValueOnce({
      providerSubjectId: 'atlassian-account-1',
      providerTenantId: null,
      email: 'person@example.com',
      emailVerified: true,
      grantedScopes: requiredScopes,
    })
    const grant = await jiraAdapter.exchangeAndVerify({
      context,
      attempt: {
        state: 'cg_state-1',
        provider: 'jira',
        nonceHash: 'unused-for-state-bound-provider',
        enrollmentId: context.enrollmentId,
        credentialGroupId: context.credentialGroupId,
        optionId: context.option.id,
        authorizationAppId: policy.authorizationAppId,
        scopeVersion: policy.scopeVersion,
        requiredScopes,
        redirectUri: prepared.redirectUri,
        invitationToken: 'invitation-1',
        createdAt: Date.now(),
      },
      code: 'code-1',
      policy,
    })

    expect(grant.providerSubjectId).toBe('atlassian-account-1')
    expect(mockGetToken).toHaveBeenLastCalledWith({
      code: 'code-1',
      redirectURI: 'https://sim.example.com/api/auth/oauth2/callback/jira',
      codeVerifier: undefined,
    })
  })

  it('requests a new optional scope without changing the policy saved accounts are held to', async () => {
    const before = await jiraAdapter.getPolicy(undefined, {})
    connectorState.jiraOptionalScopes = ['read:sprint:jira-software']
    try {
      const after = await jiraAdapter.getPolicy(undefined, {})
      expect(after).toEqual(before)
      const prepared = await jiraAdapter.prepareAuthorization(buildContext(), after)
      const url = new URL(await prepared.buildAuthorizationUrl({ state: 's', nonce: 'n' }))
      expect(url.searchParams.get('scope')?.split(' ')).toContain('read:sprint:jira-software')
    } finally {
      connectorState.jiraOptionalScopes = []
    }
  })

  it('accepts the RFC 6749 case-insensitive token type', async () => {
    mockGetToken.mockResolvedValueOnce({
      tokenType: 'BEARER',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      accessTokenExpiresAt: new Date('2026-08-14T01:00:00Z'),
    })
    await expect(exchange()).resolves.toMatchObject({ accessToken: 'access-1' })
  })

  it('still rejects a token type that is not bearer at all', async () => {
    mockGetToken.mockResolvedValueOnce({
      tokenType: 'mac',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    })
    await expect(exchange()).rejects.toMatchObject({ statusCode: 502 })
  })

  it("fails a connector's built-in code exchange closed with 503 when its organization's gateway is unavailable", async () => {
    connectorState.builtInExchange = true
    const sharedIpFetch = vi.fn(async () =>
      Response.json({ token_type: 'Bearer', access_token: 'access-1' })
    )
    vi.stubGlobal('fetch', sharedIpFetch)
    networkConfigMockFns.mockIsOutboundRoutingEnabled.mockReturnValue(true)
    networkConfigMockFns.mockResolveOutboundRoute.mockRejectedValue(
      new OutboundRoutingError('GATEWAY_UNAVAILABLE')
    )

    const failure = await runWithOutboundOrganization('org-1', exchange).catch(
      (error: unknown) => error
    )
    expect(statusForOrchestrationError(asOrchestrationError(failure)?.code)).toBe(503)
    expect(networkConfigMockFns.mockResolveOutboundRoute).toHaveBeenCalledWith('org-1')
    expect(sharedIpFetch).not.toHaveBeenCalled()
  })
})
