import { db } from '@sim/db'
import { dbChainMockFns, queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import {
  billingIdentityLockMock,
  billingIdentityLockMockFns,
} from '@sim/testing/mocks/billing-identity-lock.mock'
import {
  billingPayerTransferMock,
  billingPayerTransferMockFns,
} from '@sim/testing/mocks/billing-payer-transfer.mock'
import { idMock, idMockFns } from '@sim/testing/mocks/id.mock'
import {
  organizationMembershipMock,
  organizationMembershipMockFns,
} from '@sim/testing/mocks/organization-membership.mock'
import { tableBillingMock } from '@sim/testing/mocks/table-billing.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockAcquireInvitationMutationLocks } = vi.hoisted(() => ({
  mockAcquireInvitationMutationLocks: vi.fn(),
}))
const { mockChangeProjectAndWorkspaceStoragePayersInTx } = billingPayerTransferMockFns

vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
vi.mock('@/lib/billing/organizations/identity-lock', () => billingIdentityLockMock)

vi.mock('@/lib/billing/storage/payer-transfer', () => billingPayerTransferMock)

vi.mock('@/lib/invitations/locks', () => ({
  acquireInvitationMutationLocks: mockAcquireInvitationMutationLocks,
}))

vi.mock('@/lib/table/billing', () => tableBillingMock)

vi.mock('@sim/utils/id', () => idMock)
vi.mock('@sim/audit', () => auditMock)

import {
  attachOwnedWorkspacesToOrganization,
  detachOrganizationWorkspaces,
  detachOrganizationWorkspacesTx,
  WorkspaceOrganizationMembershipConflictError,
} from '@/lib/workspaces/organization-workspaces'

const { mockReapplyPaidOrgJoinBillingForExistingMemberTx } = organizationMembershipMockFns
const { mockAcquireOrganizationMutationLock } = billingIdentityLockMockFns

idMockFns.mockGenerateId.mockReturnValue('generated-id')
idMockFns.mockGenerateShortId.mockReturnValue('short-id')

describe('organization workspace helpers', () => {
  beforeEach(() => {
    resetDbChainMock()
    dbChainMockFns.execute.mockResolvedValue([{ acquired: true }])
    mockChangeProjectAndWorkspaceStoragePayersInTx.mockReset()
    mockReapplyPaidOrgJoinBillingForExistingMemberTx.mockReset()
    mockReapplyPaidOrgJoinBillingForExistingMemberTx.mockResolvedValue({
      proUsageSnapshotted: false,
      proCancelledAtPeriodEnd: false,
    })
  })

  afterAll(() => {
    resetDbChainMock()
  })

  it('fails before attaching workspaces when an existing member belongs to another organization', async () => {
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [
      { id: 'ws-1', billedAccountUserId: 'user-1', organizationId: null },
    ])
    queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
    queueTableRows(schemaMock.permissions, [{ userId: 'owner-1' }, { userId: 'member-2' }])
    queueTableRows(schemaMock.member, [
      { userId: 'member-2', organizationId: 'org-2', kind: 'team' },
    ])

    await expect(
      attachOwnedWorkspacesToOrganization({
        ownerUserId: 'user-1',
        organizationId: 'org-1',
      })
    ).rejects.toBeInstanceOf(WorkspaceOrganizationMembershipConflictError)

    expect(mockReapplyPaidOrgJoinBillingForExistingMemberTx).not.toHaveBeenCalled()
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('keeps cross-org members external and still attaches when policy is keep-external', async () => {
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [
      { id: 'ws-1', billedAccountUserId: 'user-1', organizationId: null },
    ])
    queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
    queueTableRows(schemaMock.permissions, [{ userId: 'owner-1' }, { userId: 'member-2' }])
    queueTableRows(schemaMock.member, [
      { userId: 'owner-1', organizationId: 'org-1', kind: 'team' },
      { userId: 'member-2', organizationId: 'org-2', kind: 'team' },
    ])
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'ws-1' }])

    const result = await attachOwnedWorkspacesToOrganization({
      ownerUserId: 'user-1',
      organizationId: 'org-1',
      externalMemberPolicy: 'keep-external',
    })

    expect(result.attachedWorkspaceIds).toEqual(['ws-1'])
    expect(result.skippedMembers).toEqual([
      {
        userId: 'member-2',
        reason: 'Already a member of another organization; kept as external workspace member',
      },
    ])
    expect(mockReapplyPaidOrgJoinBillingForExistingMemberTx).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'owner-1',
      'org-1'
    )
    expect(dbChainMockFns.update).toHaveBeenCalled()
  })

  it('never joins a collaborator who is not already a member, under any policy', async () => {
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [
      { id: 'ws-1', billedAccountUserId: 'user-1', organizationId: null },
    ])
    queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
    queueTableRows(schemaMock.permissions, [
      { userId: 'owner-1' },
      { userId: 'loner' },
      { userId: 'solo' },
    ])
    queueTableRows(schemaMock.member, [
      { userId: 'owner-1', organizationId: 'org-1', kind: 'team' },
      { userId: 'solo', organizationId: 'solo-personal', kind: 'personal' },
    ])
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'ws-1' }])

    const result = await attachOwnedWorkspacesToOrganization({
      ownerUserId: 'user-1',
      organizationId: 'org-1',
      externalMemberPolicy: 'keep-external',
    })

    expect(result.attachedWorkspaceIds).toEqual(['ws-1'])
    expect(result.skippedMembers).toEqual([
      { userId: 'loner', reason: 'Not an organization member; kept as external workspace member' },
      {
        userId: 'solo',
        reason: 'Holds a personal organization; kept as external workspace member',
      },
    ])
    expect(mockReapplyPaidOrgJoinBillingForExistingMemberTx).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'owner-1',
      'org-1'
    )
  })

  it('attaches an archived workspace without joining its collaborators', async () => {
    queueTableRows(schemaMock.workspace, [{ id: 'ws-archived' }])
    queueTableRows(schemaMock.workspace, [{ id: 'ws-archived' }])
    queueTableRows(schemaMock.workspace, [
      {
        id: 'ws-archived',
        billedAccountUserId: 'user-1',
        organizationId: null,
        archivedAt: new Date(),
      },
    ])
    queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
    dbChainMockFns.returning.mockResolvedValueOnce([{ id: 'ws-archived' }])

    const result = await attachOwnedWorkspacesToOrganization({
      ownerUserId: 'user-1',
      organizationId: 'org-1',
      externalMemberPolicy: 'keep-external',
      includeArchived: true,
    })

    // Purview: the archived workspace still moves into the organization…
    expect(result.attachedWorkspaceIds).toEqual(['ws-archived'])
    // …but nobody is billed as a member off the back of it.
    expect(mockReapplyPaidOrgJoinBillingForExistingMemberTx).not.toHaveBeenCalled()
  })

  it('rolls back membership work when a concurrent move wins before the locked re-read', async () => {
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
    queueTableRows(schemaMock.workspace, [])

    const result = await attachOwnedWorkspacesToOrganization({
      ownerUserId: 'user-1',
      organizationId: 'org-1',
      externalMemberPolicy: 'keep-external',
    })

    expect(result).toEqual({ attachedWorkspaceIds: [], skippedMembers: [] })
    expect(mockAcquireInvitationMutationLocks).toHaveBeenCalledWith(expect.anything(), {
      invitationIds: [],
      workspaceIds: ['ws-1'],
    })
    expect(mockReapplyPaidOrgJoinBillingForExistingMemberTx).not.toHaveBeenCalled()
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
  })

  it.each(['standalone', 'enlisted'] as const)(
    'detaches with invitation locks before the organization fence and payer transfer in a %s transaction',
    async (mode) => {
      queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
      queueTableRows(schemaMock.invitation, [{ id: 'invite-pending' }, { id: 'invite-terminal' }])
      queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
      queueTableRows(schemaMock.workspace, [
        { id: 'ws-1', ownerId: 'creator-1', billedAccountUserId: 'old-owner' },
      ])
      queueTableRows(schemaMock.invitation, [{ id: 'invite-pending' }, { id: 'invite-terminal' }])
      queueTableRows(schemaMock.workspace, [{ id: 'project-1' }])
      queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
      queueTableRows(schemaMock.project, [
        { id: 'project-1', organizationId: 'org-1', ownerId: 'creator-1' },
      ])
      queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])

      const result =
        mode === 'standalone'
          ? await detachOrganizationWorkspaces('org-1')
          : await db.transaction((tx) => detachOrganizationWorkspacesTx(tx, 'org-1'))

      expect(result.detachedWorkspaceIds).toEqual(['ws-1'])
      expect(result.billedAccountUserId).toBe('owner-1')
      expect(mockAcquireInvitationMutationLocks).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          invitationIds: ['invite-pending', 'invite-terminal'],
          workspaceIds: ['ws-1'],
        }
      )
      expect(mockAcquireOrganizationMutationLock).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        'org-1'
      )
      expect(dbChainMockFns.select.mock.invocationCallOrder[0]).toBeLessThan(
        mockAcquireInvitationMutationLocks.mock.invocationCallOrder[0]
      )
      expect(mockAcquireInvitationMutationLocks.mock.invocationCallOrder[0]).toBeLessThan(
        mockAcquireOrganizationMutationLock.mock.invocationCallOrder[0]
      )
      expect(mockAcquireOrganizationMutationLock.mock.invocationCallOrder[0]).toBeLessThan(
        dbChainMockFns.select.mock.invocationCallOrder[2]
      )
      expect(mockChangeProjectAndWorkspaceStoragePayersInTx).toHaveBeenCalledTimes(1)
      expect(mockAcquireOrganizationMutationLock.mock.invocationCallOrder[0]).toBeLessThan(
        mockChangeProjectAndWorkspaceStoragePayersInTx.mock.invocationCallOrder[0]
      )
      expect(mockChangeProjectAndWorkspaceStoragePayersInTx).toHaveBeenCalledWith(
        expect.anything(),
        {
          projectChanges: [
            {
              projectId: 'project-1',
              organizationId: null,
              ownerId: 'owner-1',
              expectedCurrentOwner: { organizationId: 'org-1', ownerId: 'creator-1' },
            },
          ],
          workspaceChanges: [
            {
              workspaceId: 'ws-1',
              organizationId: null,
              billedAccountUserId: 'owner-1',
              expectedCurrentPayer: {
                organizationId: 'org-1',
                billedAccountUserId: 'old-owner',
              },
            },
          ],
        }
      )
      expect(dbChainMockFns.set).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceMode: 'grandfathered_shared',
          organizationAssignedAt: null,
        })
      )
      expect(dbChainMockFns.update.mock.calls.map(([table]) => table)).toEqual([
        schemaMock.workspace,
        schemaMock.permissionAccessRequest,
      ])
      expect(dbChainMockFns.insert).toHaveBeenCalledTimes(1)
      expect(dbChainMockFns.values).toHaveBeenCalledWith([
        expect.objectContaining({ entityId: 'ws-1', userId: 'owner-1' }),
      ])
      expect(dbChainMockFns.onConflictDoUpdate).toHaveBeenCalled()
    }
  )

  it.each(['standalone', 'enlisted'] as const)(
    'refuses newly attached workspaces before detachment writes in a %s transaction',
    async (mode) => {
      queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
      queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
      queueTableRows(schemaMock.workspace, [
        { id: 'ws-1', ownerId: 'creator-1', billedAccountUserId: 'old-owner' },
        { id: 'ws-2', ownerId: 'creator-2', billedAccountUserId: 'old-owner' },
      ])

      const result =
        mode === 'standalone'
          ? detachOrganizationWorkspaces('org-1')
          : db.transaction((tx) => detachOrganizationWorkspacesTx(tx, 'org-1'))

      await expect(result).rejects.toMatchObject({
        code: 'conflict',
        message: 'Organization workspaces changed during detachment; retry',
      })
      expect(mockAcquireInvitationMutationLocks).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          invitationIds: [],
          workspaceIds: ['ws-1'],
        }
      )
      expect(dbChainMockFns.for).not.toHaveBeenCalled()
      expect(mockChangeProjectAndWorkspaceStoragePayersInTx).not.toHaveBeenCalled()
      expect(dbChainMockFns.update).not.toHaveBeenCalled()
      expect(dbChainMockFns.insert).not.toHaveBeenCalled()
    }
  )

  it.each(['standalone', 'enlisted'] as const)(
    'refuses newly created organization invitations before detachment writes in a %s transaction',
    async (mode) => {
      queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }])
      queueTableRows(schemaMock.invitation, [{ id: 'invite-1' }])
      queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
      queueTableRows(schemaMock.workspace, [
        { id: 'ws-1', ownerId: 'creator-1', billedAccountUserId: 'old-owner' },
      ])
      queueTableRows(schemaMock.invitation, [{ id: 'invite-1' }, { id: 'invite-2' }])

      const result =
        mode === 'standalone'
          ? detachOrganizationWorkspaces('org-1')
          : db.transaction((tx) => detachOrganizationWorkspacesTx(tx, 'org-1'))

      await expect(result).rejects.toMatchObject({
        code: 'conflict',
        message: 'Organization invitations changed during detachment; retry',
      })
      expect(mockAcquireInvitationMutationLocks).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        {
          invitationIds: ['invite-1'],
          workspaceIds: ['ws-1'],
        }
      )
      expect(dbChainMockFns.for).not.toHaveBeenCalled()
      expect(mockChangeProjectAndWorkspaceStoragePayersInTx).not.toHaveBeenCalled()
      expect(dbChainMockFns.update).not.toHaveBeenCalled()
      expect(dbChainMockFns.insert).not.toHaveBeenCalled()
    }
  )

  it('detaches only the locked workspaces that still belong to the organization', async () => {
    queueTableRows(schemaMock.workspace, [{ id: 'ws-1' }, { id: 'ws-2' }])
    queueTableRows(schemaMock.invitation, [{ id: 'invite-1' }, { id: 'invite-2' }])
    queueTableRows(schemaMock.member, [{ userId: 'owner-1' }])
    queueTableRows(schemaMock.workspace, [
      { id: 'ws-2', ownerId: 'creator-2', billedAccountUserId: 'old-owner' },
    ])
    queueTableRows(schemaMock.invitation, [{ id: 'invite-2' }])
    queueTableRows(schemaMock.workspace, [{ id: 'project-2' }])
    queueTableRows(schemaMock.workspace, [{ id: 'ws-2' }])
    queueTableRows(schemaMock.project, [
      { id: 'project-2', organizationId: 'org-1', ownerId: 'creator-2' },
    ])
    queueTableRows(schemaMock.workspace, [{ id: 'ws-2' }])

    const result = await detachOrganizationWorkspaces('org-1')

    expect(result.detachedWorkspaceIds).toEqual(['ws-2'])
    expect(mockAcquireInvitationMutationLocks).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      invitationIds: ['invite-1', 'invite-2'],
      workspaceIds: ['ws-1', 'ws-2'],
    })
    expect(mockChangeProjectAndWorkspaceStoragePayersInTx).toHaveBeenCalledWith(expect.anything(), {
      projectChanges: [
        {
          projectId: 'project-2',
          organizationId: null,
          ownerId: 'owner-1',
          expectedCurrentOwner: { organizationId: 'org-1', ownerId: 'creator-2' },
        },
      ],
      workspaceChanges: [expect.objectContaining({ workspaceId: 'ws-2' })],
    })
  })
})
