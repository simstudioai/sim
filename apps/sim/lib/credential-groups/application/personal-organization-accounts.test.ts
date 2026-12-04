import type { SessionPrincipal } from '@sim/auth/principal'
import { dbChainMockFns, queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import {
  credentialGroupsAvailabilityMock,
  credentialGroupsAvailabilityMockFns,
} from '@sim/testing/mocks/credential-groups-availability.mock'
import {
  credentialGroupsEnrollmentsMock,
  credentialGroupsEnrollmentsMockFns,
} from '@sim/testing/mocks/credential-groups-enrollments.mock'
import {
  credentialGroupsSelfEnrollmentMock,
  credentialGroupsSelfEnrollmentMockFns,
} from '@sim/testing/mocks/credential-groups-self-enrollment.mock'
import { urlsMockFns } from '@sim/testing/mocks/urls.mock'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  evict: vi.fn(),
}))
vi.mock('@/lib/credential-groups/enrollments', () => credentialGroupsEnrollmentsMock)
vi.mock('@/lib/mcp/connection-pool', () => ({ evictMcpServerConnections: hoisted.evict }))
vi.mock('@/lib/credential-groups/self-enrollment', () => credentialGroupsSelfEnrollmentMock)
vi.mock('@/lib/credential-groups/scoped-availability', () => credentialGroupsAvailabilityMock)

import {
  disconnectPersonalOrganizationAccount,
  listPersonalOrganizationAccounts,
  reconnectPersonalOrganizationAccount,
} from '@/lib/credential-groups/application/personal-organization-accounts'

const mocks = {
  ...hoisted,
  lock: credentialGroupsEnrollmentsMockFns.mockLockCredentialGroupEnrollmentLifecycle,
  invite: credentialGroupsSelfEnrollmentMockFns.mockCreateViewerCredentialGroupEnrollment,
  available: credentialGroupsAvailabilityMockFns.mockIsScopedCredentialGroupsAvailable,
}

const principal: SessionPrincipal = {
  kind: 'session',
  userId: 'contributor',
  sessionId: 'session-1',
}
const input = { credentialId: 'mcp-cg-person' }
const row = {
  ...input,
  displayName: 'Fireflies',
  providerId: null,
  type: 'managed_mcp',
  status: 'active',
  organizationId: 'org-1',
  organizationName: 'Acme',
  groupId: 'group-1',
  groupStatus: 'active',
  enrollmentId: 'enrollment-1',
  enrollmentStatus: 'completed',
  optionId: null,
  mcpProvider: 'fireflies',
}

describe('personal organization contributions', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.available.mockResolvedValue(true)
    mocks.invite.mockResolvedValue({
      invitationLink: 'https://sim.test/credential-groups/enroll/fixture-token',
      invitationToken: 'fixture-token',
    })
  })

  it('lists only the stable signed-in identity without requiring org membership', async () => {
    queueTableRows(schemaMock.credential, [row])
    const result = await listPersonalOrganizationAccounts.execute({ principal, input: {} })
    expect(result.accounts).toEqual([
      expect.objectContaining({
        credentialId: 'mcp-cg-person',
        providerId: 'fireflies',
        canReconnect: true,
      }),
    ])
    expect(eq).toHaveBeenCalledWith(schemaMock.credentialGroupEnrollment.userId, 'contributor')
    expect(dbChainMockFns.from).not.toHaveBeenCalledWith(schemaMock.member)
  })

  it('returns OAuth contributors to the exact account in account settings', async () => {
    queueTableRows(schemaMock.credential, [
      { ...row, type: 'managed_oauth', optionId: 'gmail-option' },
    ])
    urlsMockFns.mockGetBaseUrl.mockReturnValueOnce('https://sim.test')
    const result = await reconnectPersonalOrganizationAccount.execute({ principal, input })
    const url = new URL(result.invitationLink)
    expect(url.searchParams.get('optionId')).toBe('gmail-option')
    expect(url.searchParams.get('origin')).toBe('accounts')
    expect(result.authorizationUrl).toBe(
      'https://sim.test/api/credential-groups/enroll/fixture-token/oauth/gmail-option?origin=accounts'
    )
    expect(dbChainMockFns.from).not.toHaveBeenCalledWith(schemaMock.member)
  })

  it('refuses disconnect of another contributor’s account', async () => {
    queueTableRows(schemaMock.credential, [])
    await expect(
      disconnectPersonalOrganizationAccount.execute({ principal, input })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('rechecks ownership under the lifecycle lock before revoking', async () => {
    queueTableRows(schemaMock.credential, [row])
    queueTableRows(schemaMock.credential, [])
    await expect(
      disconnectPersonalOrganizationAccount.execute({ principal, input })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(mocks.lock).toHaveBeenCalledWith(expect.any(Object), 'enrollment-1')
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('revokes locally and invalidates pending attempts even with the flag off', async () => {
    queueTableRows(schemaMock.credential, [row])
    queueTableRows(schemaMock.credential, [row])
    mocks.available.mockResolvedValue(false)
    await disconnectPersonalOrganizationAccount.execute({ principal, input })
    expect(dbChainMockFns.set).toHaveBeenCalledWith(
      expect.objectContaining({ managedOauthStatus: 'revoked', revokedAt: expect.any(Date) })
    )
    expect(dbChainMockFns.update).toHaveBeenCalledWith(schemaMock.credentialGroupEnrollmentLink)
    expect(mocks.evict).toHaveBeenCalledWith('mcp-cg-person', expect.any(String))
    expect(mocks.available).not.toHaveBeenCalled()
  })

  it('does not restore an enrollment revoked by its administrator', async () => {
    queueTableRows(schemaMock.credential, [{ ...row, enrollmentStatus: 'revoked' }])
    await expect(
      reconnectPersonalOrganizationAccount.execute({ principal, input })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(mocks.invite).not.toHaveBeenCalled()
  })
})
