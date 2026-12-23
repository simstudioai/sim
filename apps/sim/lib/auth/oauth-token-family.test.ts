import {
  dbChainMock,
  dbChainMockFns,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
} from '@sim/testing'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import {
  organizationMembershipMock,
  organizationMembershipMockFns,
} from '@sim/testing/mocks/organization-membership.mock'
import { permissionGroupLocksMock } from '@sim/testing/mocks/permission-group-locks.mock'
import { permissionGroupsResolveMock } from '@sim/testing/mocks/permission-groups-resolve.mock'
import { resetUrlsMock, urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
vi.mock('@/lib/permission-groups/locks', () => permissionGroupLocksMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/permission-groups/capability-assertions', () => ({
  capabilityDeniedBy: vi.fn(() => false),
}))

import { rotateOAuthRefreshToken } from '@/lib/auth/oauth-token-family'

organizationMembershipMockFns.mockGetUserOrganization.mockResolvedValue(null)
urlsMockFns.mockGetBaseUrl.mockReturnValue('https://sim.example')
afterAll(resetUrlsMock)

const resource = 'https://sim.example/api/mcp/search/organizations/one'
const credentials = { clientId: 'search-client', method: 'none' as const }
const scopes = ['search:read', 'offline_access']
const DAY_MS = 86_400_000
const loginEnds = getMockLogger('OAuthTokenFamily').info

function queueGrant(
  target: string | null,
  grantedScopes = scopes,
  presented: { revoked?: Date; expiresAt?: Date; generation?: number } = {},
  login: { createdAt?: Date; expiresAt?: Date; currentGeneration?: number } = {}
) {
  const client = {
    ...credentials,
    clientSecret: null,
    disabled: false,
    public: true,
    tokenEndpointAuthMethod: 'none',
    grantTypes: ['authorization_code', 'refresh_token'],
    scopes: grantedScopes,
    skipConsent: false,
  }
  const token = {
    id: 'refresh-1',
    clientId: credentials.clientId,
    sessionId: null,
    userId: 'user-1',
    referenceId: null,
    expiresAt: new Date(Date.now() + 86_400_000),
    revoked: null,
    authTime: new Date(),
    scopes: grantedScopes,
    resource: target,
    familyId: 'family-1',
    familyConsentId: 'consent-1',
    generation: 0,
    ...presented,
  }
  queueTableRows(schemaMock.oauthClient, [client])
  queueTableRows(schemaMock.oauthClient, [client])
  queueTableRows(schemaMock.oauthRefreshToken, [token])
  queueTableRows(schemaMock.oauthRefreshToken, [token])
  queueTableRows(schemaMock.user, [{ id: 'user-1', banned: false }])
  queueTableRows(schemaMock.oauthConsent, [{ id: 'consent-1', scopes: grantedScopes }])
  queueTableRows(schemaMock.oauthTokenFamily, [
    {
      id: token.familyId,
      clientId: token.clientId,
      userId: token.userId,
      sessionId: token.sessionId,
      referenceId: token.referenceId,
      currentGeneration: 0,
      createdAt: new Date(),
      expiresAt: token.expiresAt,
      ...login,
    },
  ])
  dbChainMockFns.returning.mockResolvedValueOnce([{ id: token.id }])
}

describe('OAuth refresh audience binding', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it.each([resource, undefined])(
    'retains the original audience when refreshed with %s',
    async (requested) => {
      queueGrant(resource)
      const result = await rotateOAuthRefreshToken({
        credentials,
        refreshToken: 'sim_ort_original',
        resource: requested,
      })
      expect(result.success).toBe(true)
      expect(dbChainMockFns.values).toHaveBeenCalledTimes(2)
      for (const [values] of dbChainMockFns.values.mock.calls) {
        expect(values).toMatchObject({ resource })
      }
    }
  )

  it('cannot change the audience or convert an old API grant into a Search grant', async () => {
    queueGrant(resource)
    const substituted = await rotateOAuthRefreshToken({
      credentials,
      refreshToken: 'sim_ort_original',
      resource: `${resource}-other`,
    })
    expect(substituted).toMatchObject({
      success: false,
      error: 'invalid_target',
      reason: 'wrong_resource',
    })
    expect(dbChainMockFns.transaction).not.toHaveBeenCalled()
    expect(dbChainMockFns.update).not.toHaveBeenCalled()

    resetDbChainMock()
    queueGrant(null, ['api:read', 'offline_access'])
    const expanded = await rotateOAuthRefreshToken({
      credentials,
      refreshToken: 'sim_ort_original',
      resource,
    })
    expect(expanded).toMatchObject({
      success: false,
      error: 'invalid_target',
      reason: 'wrong_resource',
    })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('keeps audience restriction even when an access token narrows away its Search scope', async () => {
    queueGrant(resource)
    const result = await rotateOAuthRefreshToken({
      credentials,
      refreshToken: 'sim_ort_original',
      requestedScopes: ['offline_access'],
    })
    expect(result).toMatchObject({ success: true, value: { scope: 'offline_access' } })
    expect(dbChainMockFns.values).toHaveBeenLastCalledWith(
      expect.objectContaining({ resource, scopes: ['offline_access'] })
    )
  })

  it.each([undefined, 'https://sim.example/api/mcp/search/workspace-one'])(
    'does not renew a removed workspace resource when resource is %s',
    async (requestedResource) => {
      queueGrant('https://sim.example/api/mcp/search/workspace-one')
      const result = await rotateOAuthRefreshToken({
        credentials,
        refreshToken: 'sim_ort_original',
        ...(requestedResource ? { resource: requestedResource } : {}),
      })
      expect(result).toMatchObject({
        success: false,
        error: 'invalid_target',
        reason: 'resource_unsupported',
      })
      expect(dbChainMockFns.transaction).not.toHaveBeenCalled()
      expect(dbChainMockFns.values).not.toHaveBeenCalled()
    }
  )

  it('preserves unscoped API grants and refuses scope escalation', async () => {
    queueGrant(null, ['api:read', 'offline_access'])
    const oldGrant = await rotateOAuthRefreshToken({
      credentials,
      refreshToken: 'sim_ort_original',
    })
    expect(oldGrant.success).toBe(true)
    expect(dbChainMockFns.values).toHaveBeenLastCalledWith(
      expect.objectContaining({ resource: null })
    )

    resetDbChainMock()
    queueGrant(resource)
    const escalated = await rotateOAuthRefreshToken({
      credentials,
      refreshToken: 'sim_ort_original',
      requestedScopes: ['api:write'],
    })
    expect(escalated).toMatchObject({
      success: false,
      error: 'invalid_scope',
      reason: 'invalid_scope',
    })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })
})

describe('OAuth refresh token reuse', () => {
  beforeEach(() => {
    resetDbChainMock()
    auditMockFns.mockRecordAudit.mockClear()
  })

  const past = new Date(Date.now() - 60_000)

  it.each([
    { presented: 'a used token', token: { revoked: past }, recorded: 1, reason: 'token_reused' },
    {
      presented: 'an expired token',
      token: { expiresAt: past },
      recorded: 0,
      reason: 'expired',
    },
    {
      presented: 'a used token whose grant has expired',
      token: { revoked: past, expiresAt: past },
      recorded: 0,
      reason: 'expired',
    },
  ])(
    'reports $presented $recorded time(s), against its owner, as $reason',
    async ({ token, recorded, reason }) => {
      queueGrant(null, ['api:read', 'offline_access'], token)
      queueTableRows(schemaMock.user, [{ id: 'user-1', name: 'Owner', email: 'owner@example.com' }])
      queueTableRows(schemaMock.member, [{ organizationId: 'org-1' }])

      const result = await rotateOAuthRefreshToken({
        credentials,
        refreshToken: 'sim_ort_original',
      })

      expect(result).toMatchObject({ success: false, error: 'invalid_grant', reason })
      expect(dbChainMockFns.delete).toHaveBeenCalledTimes(1)
      expect(loginEnds).toHaveBeenCalledExactlyOnceWith('OAuth token family ended', {
        reason,
        families: 1,
      })
      expect(auditMockFns.mockRecordAudit).toHaveBeenCalledTimes(recorded)
      if (recorded) {
        expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'auth.refresh_token_reused',
            actorId: null,
            metadata: expect.objectContaining({ organizationId: 'org-1', targetUserId: 'user-1' }),
          })
        )
      }
    }
  )
})

describe('OAuth login lifetime', () => {
  const now = new Date('2026-12-22T12:00:00Z')
  const daysAgo = (days: number) => new Date(now.getTime() - days * DAY_MS)
  const daysAhead = (days: number) => new Date(now.getTime() + days * DAY_MS)

  beforeEach(() => {
    resetDbChainMock()
    auditMockFns.mockRecordAudit.mockClear()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function rotate() {
    return rotateOAuthRefreshToken({ credentials, refreshToken: 'sim_ort_original' })
  }

  it.each([
    { case: 'in use since 10 days ago', signedIn: 10, stored: 20, expected: daysAhead(30) },
    { case: 'near its 90-day cap', signedIn: 89, stored: 0.5, expected: daysAhead(1) },
  ])('slides a login $case to the earlier of 30 more days and its cap', async (grant) => {
    queueGrant(
      null,
      ['api:read', 'offline_access'],
      { expiresAt: daysAhead(grant.stored) },
      { createdAt: daysAgo(grant.signedIn), expiresAt: daysAhead(grant.stored) }
    )

    const result = await rotate()

    expect(result.success).toBe(true)
    expect(dbChainMockFns.set).toHaveBeenCalledWith({
      currentGeneration: 1,
      expiresAt: grant.expected,
    })
    expect(dbChainMockFns.values).toHaveBeenCalledWith(
      expect.objectContaining({ generation: 1, expiresAt: grant.expected })
    )
    expect(loginEnds).not.toHaveBeenCalled()
  })

  it('refuses a login past its 90-day cap as expired even if its stored expiry is later', async () => {
    queueGrant(
      null,
      ['api:read', 'offline_access'],
      { expiresAt: daysAhead(20) },
      { createdAt: daysAgo(91), expiresAt: daysAhead(20) }
    )

    const result = await rotate()

    expect(result).toMatchObject({ success: false, error: 'invalid_grant', reason: 'expired' })
    expect(dbChainMockFns.delete).toHaveBeenCalledTimes(1)
    expect(dbChainMockFns.values).not.toHaveBeenCalled()
    expect(loginEnds).toHaveBeenCalledExactlyOnceWith('OAuth token family ended', {
      reason: 'expired',
      families: 1,
    })
  })

  it('logs no ended login when the refusal deletes the login but the transaction rolls back', async () => {
    queueGrant(
      null,
      ['api:read', 'offline_access'],
      { expiresAt: daysAhead(20) },
      { createdAt: daysAgo(91), expiresAt: daysAhead(20) }
    )
    dbChainMockFns.transaction.mockImplementationOnce(async (run: (tx: unknown) => unknown) => {
      await run(dbChainMock.db)
      throw new Error('commit failed')
    })

    await expect(rotate()).rejects.toThrow('commit failed')

    expect(dbChainMockFns.delete).toHaveBeenCalledTimes(1)
    expect(loginEnds).not.toHaveBeenCalled()
  })

  it('keeps an hourly refresher signed in past 1,000 refreshes, until its 90 days run out', async () => {
    const hourlyFor90Days = 2_160
    queueGrant(
      null,
      ['api:read', 'offline_access'],
      { expiresAt: daysAhead(20), generation: hourlyFor90Days - 1 },
      {
        createdAt: daysAgo(80),
        expiresAt: daysAhead(20),
        currentGeneration: hourlyFor90Days - 1,
      }
    )

    const result = await rotate()

    expect(result.success).toBe(true)
    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({ currentGeneration: hourlyFor90Days })
    )
    expect(loginEnds).not.toHaveBeenCalled()
  })

  it('ends a login at 10,000 refreshes', async () => {
    queueGrant(
      null,
      ['api:read', 'offline_access'],
      { expiresAt: daysAhead(20), generation: 10_000 },
      { createdAt: daysAgo(10), expiresAt: daysAhead(20), currentGeneration: 10_000 }
    )

    const result = await rotate()

    expect(result).toMatchObject({ success: false, reason: 'rotation_limit' })
    expect(dbChainMockFns.values).not.toHaveBeenCalled()
  })

  it('treats an old generation that outlived its own expiry as reuse while the login is live', async () => {
    queueGrant(
      null,
      ['api:read', 'offline_access'],
      { revoked: daysAgo(40), expiresAt: daysAgo(10), generation: 0 },
      { createdAt: daysAgo(40), expiresAt: daysAhead(25), currentGeneration: 3 }
    )
    queueTableRows(schemaMock.user, [{ id: 'user-1', name: 'Owner', email: 'owner@example.com' }])
    queueTableRows(schemaMock.member, [])

    const result = await rotate()

    expect(result).toMatchObject({ success: false, reason: 'token_reused' })
    expect(dbChainMockFns.delete).toHaveBeenCalledTimes(1)
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.refresh_token_reused' })
    )
    expect(loginEnds).toHaveBeenCalledExactlyOnceWith('OAuth token family ended', {
      reason: 'token_reused',
      families: 1,
    })
  })
})
