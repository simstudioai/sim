import { type Principal, UNATTRIBUTED_TURN_ACTOR_NAME } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditMock,
  auditMockFns,
  authMockFns,
  dbChainMockFns,
  queueTableRows,
  resetDbChainMock,
  schemaMock,
} from '@sim/testing'
import { createDelegatedPrincipal } from '@sim/testing/factories/principal.factory'
import {
  organizationMembershipMock,
  organizationMembershipMockFns,
} from '@sim/testing/mocks/organization-membership.mock'
import {
  organizationSeatsMock,
  organizationSeatsMockFns,
} from '@sim/testing/mocks/organization-seats.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  revoke: vi.fn(),
}))
vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)
vi.mock('@/lib/workspaces/access/workspace-access', () => ({
  revokeWorkspaceAccessTx: hoisted.revoke,
}))
vi.mock('@/lib/projects/resource-handoff', () => ({
  lockProjectsForResourceDepartureTx: vi.fn(),
}))
vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
vi.mock('@/lib/billing/organizations/seats', () => organizationSeatsMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { removeWorkspaceMember } from '@/lib/workspaces/application/remove-member'

const mocks = {
  ...hoisted,
  seats: organizationSeatsMockFns.mockReconcileOrganizationSeats,
  role: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  context: workspaceContextMockFns.mockResolveActiveWorkspaceApplicationContext,
  orgAdmin: permissionsMockFns.mockIsOrganizationAdminOrOwner,
  removeOrg: organizationMembershipMockFns.mockRemoveUserFromOrganization,
}

const delegated = createDelegatedPrincipal({
  subjectUserId: 'actor',
  workspaceId: '11111111-1111-4111-8111-111111111111',
  delegationId: 'call',
  audience: 'sim:settings',
})

function queueWorkspace(
  options: {
    userId?: string
    role?: string
    organizationId?: string
    ownerId?: string
    billedAccountUserId?: string
    missingTarget?: boolean
  } = {}
) {
  const workspaceRow = {
    ownerId: options.ownerId ?? 'owner',
    billedAccountUserId: options.billedAccountUserId ?? 'billing',
    organizationId: options.organizationId ?? null,
  }
  /** Read once to choose the member row to lock, then again under the workspace row lock. */
  queueTableRows(schemaMock.workspace, [workspaceRow])
  queueTableRows(schemaMock.workspace, [workspaceRow])
  if (options.organizationId)
    queueTableRows(schemaMock.member, [
      { userId: options.userId ?? 'target', role: 'member' },
      { userId: workspaceRow.billedAccountUserId, role: 'owner' },
    ])
  queueTableRows(
    schemaMock.permissions,
    options.missingTarget
      ? []
      : [{ userId: options.userId ?? 'target', permissionType: options.role ?? 'read' }]
  )
  if (options.organizationId) queueTableRows(schemaMock.member, [{ id: 'org-member' }])
}

const remove = (userId = 'target', principal: Principal = delegated) =>
  removeWorkspaceMember.execute({
    principal,
    input: { workspaceId: '11111111-1111-4111-8111-111111111111', userId },
  })

describe('workspace member removal', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.context.mockResolvedValue({
      workspaceId: '11111111-1111-4111-8111-111111111111',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
    })
    mocks.role.mockResolvedValue('admin')
    mocks.orgAdmin.mockResolvedValue(false)
    mocks.revoke.mockResolvedValue({ revoked: true, ownershipTransferred: false, stoppedRuns: [] })
    mocks.removeOrg.mockResolvedValue({ success: true, removed: true })
    mocks.seats.mockResolvedValue({ changed: true })
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'actor' },
      session: { id: 'live-session' },
    })
  })

  it.each(['read', 'write'])(
    'allows a %s member to leave but not remove someone else',
    async (role) => {
      mocks.role.mockResolvedValue(role)
      queueWorkspace({ userId: 'actor', role })
      expect(await remove('actor')).toMatchObject({ selfRemoval: true })
      mocks.revoke.mockClear()
      await expect(remove()).rejects.toThrow('Insufficient workspace permissions')
      expect(mocks.revoke).not.toHaveBeenCalled()
    }
  )

  it('allows owner-only membership to transfer to the billing account', async () => {
    queueWorkspace({ ownerId: 'target', missingTarget: true })
    mocks.revoke.mockResolvedValue({ revoked: true, ownershipTransferred: true, stoppedRuns: [] })
    expect(await remove()).toMatchObject({ ownershipTransferred: true, removedUserRole: 'owner' })
  })

  it('refuses billing-account removal before revoking access', async () => {
    queueWorkspace({ billedAccountUserId: 'target' })
    await expect(remove()).rejects.toThrow('Cannot remove the workspace billing account')
    expect(mocks.revoke).not.toHaveBeenCalled()
  })

  it.each(['actor', 'target'])(
    'preserves inherited organization-admin access for %s',
    async (userId) => {
      queueWorkspace({ organizationId: 'org', userId })
      mocks.orgAdmin.mockResolvedValue(true)
      await expect(remove(userId)).rejects.toThrow(
        'Organization admins are automatically workspace admins'
      )
      expect(mocks.revoke).not.toHaveBeenCalled()
    }
  )

  it('throws a refusal before the transaction can commit any ownership changes', async () => {
    queueWorkspace()
    mocks.revoke.mockResolvedValue({
      revoked: false,
      reason: 'unresolved-workflows',
      unresolvedWorkspaceIds: ['workflow'],
    })
    let committed = false
    dbChainMockFns.transaction.mockImplementationOnce(async (callback) => {
      const result = await callback(db)
      committed = true
      return result
    })
    await expect(remove()).rejects.toThrow()
    expect(committed).toBe(false)
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })

  it('retains membership and seat when another organization workspace remains', async () => {
    queueWorkspace({ organizationId: 'org' })
    mocks.removeOrg.mockResolvedValue({ success: true, removed: false })
    expect(await remove()).toMatchObject({ organizationRemoval: false })
    expect(mocks.seats).not.toHaveBeenCalled()
  })

  it.each(['membership', 'seats'])(
    'audits the committed removal when %s reconciliation fails',
    async (stage) => {
      queueWorkspace({ organizationId: 'org' })
      if (stage === 'membership')
        mocks.removeOrg.mockRejectedValue(new Error('Database unavailable'))
      else mocks.seats.mockRejectedValue(new Error('Provider unavailable'))
      expect(await remove()).toMatchObject({ success: true, reconciliationPending: true })
      expect(auditMockFns.mockRecordAudit).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    ['the person whose Chat turn it was', true, { actorId: 'actor' }],
    [
      'no one for a stand-in turn',
      false,
      { actorId: null, actorName: UNATTRIBUTED_TURN_ACTOR_NAME },
    ],
  ])('has the freed seat’s entry name %s', async (_label, userIsActing, audit) => {
    queueWorkspace({ organizationId: 'org' })
    mocks.removeOrg.mockResolvedValue({ success: true, removed: true, stoppedRuns: [] })
    await remove('target', { ...delegated, userIsActing })
    expect(mocks.seats).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        actor: { userId: 'actor', audit: expect.objectContaining(audit) },
      })
    )
  })

  it('rejects wrong-workspace and expired delegation before removing access', async () => {
    await expect(remove('target', { ...delegated, workspaceId: 'foreign' })).rejects.toThrow()
    await expect(remove('target', { ...delegated, expiresAt: new Date(0) })).rejects.toThrow()
    expect(mocks.revoke).not.toHaveBeenCalled()
  })
})
