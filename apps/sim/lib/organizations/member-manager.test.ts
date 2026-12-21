import { member, user } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import {
  organizationMembershipMock,
  organizationMembershipMockFns,
} from '@sim/testing/mocks/organization-membership.mock'
import {
  organizationSeatsMock,
  organizationSeatsMockFns,
} from '@sim/testing/mocks/organization-seats.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  scim: vi.fn(),
}))
vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
vi.mock('@/lib/billing/organizations/seats', () => organizationSeatsMock)
vi.mock('@/ee/scim/lib/managed-membership', () => ({
  assertMembershipNotScimManaged: hoisted.scim,
}))
/** The real delivery outlives the call: it polls for each stopped run to settle. */
vi.mock('@/lib/mothership/request/application/stop-delivery', () => ({
  deliverRunStops: vi.fn(),
}))

import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  removeOrganizationMemberRecord,
  updateOrganizationMemberRecord,
} from '@/lib/organizations/member-manager'

const mocks = {
  ...hoisted,
  seats: organizationSeatsMockFns.mockReconcileOrganizationSeats,
  locks: organizationMembershipMockFns.mockAcquireOrganizationUserMutationLocks,
  remove: organizationMembershipMockFns.mockRemoveUserFromOrganization,
  external: organizationMembershipMockFns.mockRemoveExternalUserFromOrganizationWorkspaces,
}

const input = {
  organizationId: 'org',
  actorUserId: 'actor',
  auditActor: { actorId: 'actor' },
  userId: 'target',
  role: 'admin' as const,
}
const target = {
  id: 'membership',
  userId: 'target',
  organizationId: 'org',
  role: 'member',
  userName: 'Member',
  userEmail: 'person@example.com',
  createdAt: new Date(),
}
beforeEach(() => {
  vi.resetAllMocks()
  resetDbChainMock()
  mocks.remove.mockResolvedValue({ success: true, stoppedRuns: [] })
  mocks.seats.mockResolvedValue({ changed: false })
})
describe('organization member managers', () => {
  it('rejects a demoted actor under the mutation lock', async () => {
    queueTableRows(member, [{ role: 'member' }])
    await expect(updateOrganizationMemberRecord(input)).rejects.toMatchObject({
      code: 'forbidden',
      detailCode: 'ORGANIZATION_ADMIN_REQUIRED',
    })
    expect(mocks.locks.mock.invocationCallOrder[0]).toBeLessThan(
      dbChainMockFns.select.mock.invocationCallOrder[0]
    )
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('keeps owner protection and SCIM authority in the locked mutation', async () => {
    queueTableRows(member, [{ role: 'admin' }])
    queueTableRows(member, [{ ...target, role: 'owner' }])
    await expect(updateOrganizationMemberRecord(input)).rejects.toMatchObject({
      code: 'validation',
    })
    queueTableRows(member, [{ role: 'admin' }])
    queueTableRows(member, [target])
    mocks.scim.mockRejectedValue(
      new ForbiddenOperationError('SCIM_MANAGED_MEMBERSHIP', 'Managed by SCIM')
    )
    await expect(updateOrganizationMemberRecord(input)).rejects.toMatchObject({
      detailCode: 'SCIM_MANAGED_MEMBERSHIP',
    })
    expect(dbChainMockFns.update).not.toHaveBeenCalled()
  })

  it('preserves successful emergency removal after billing reconciliation fails', async () => {
    queueTableRows(member, [target])
    mocks.seats.mockRejectedValue(new Error('Billing unavailable'))
    await expect(removeOrganizationMemberRecord(input)).resolves.toMatchObject({
      membershipType: 'internal',
      removal: { success: true },
      seatReduction: { changed: false },
    })
    expect(mocks.remove).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: 'actor', memberId: 'membership', onError: 'throw' })
    )
    expect(mocks.scim).not.toHaveBeenCalled()
  })

  it('never returns the stopped runs’ workflow and sandbox identities to the caller', async () => {
    const stoppedRuns = [
      {
        id: 'run',
        streamId: 'stream',
        userId: 'target',
        chatId: 'chat',
        desktopDeviceId: null,
        clientWorkflowExecutionIds: ['execution'],
        detachedWorkflowExecutionIds: [],
        sandboxProcesses: [],
      },
    ]
    queueTableRows(member, [target])
    mocks.remove.mockResolvedValue({ success: true, stoppedRuns })
    const internal = await removeOrganizationMemberRecord(input)
    expect(internal.removal).not.toHaveProperty('stoppedRuns')

    queueTableRows(member, [])
    queueTableRows(user, [{ id: 'target', name: 'Person', email: 'person@example.com' }])
    mocks.external.mockResolvedValue({ success: true, workspaceAccessRevoked: 1, stoppedRuns })
    const external = await removeOrganizationMemberRecord(input)
    expect(external.removal).not.toHaveProperty('stoppedRuns')
  })

  it('reports membership added before external-removal preflight as a conflict', async () => {
    queueTableRows(member, [])
    queueTableRows(user, [{ id: 'target', name: 'Person', email: 'person@example.com' }])
    mocks.external.mockResolvedValue({
      success: false,
      error: 'User is an organization member',
      stoppedRuns: [],
    })

    await expect(removeOrganizationMemberRecord(input)).rejects.toMatchObject({
      code: 'conflict',
      message: 'User is an organization member',
    })
    expect(mocks.remove).not.toHaveBeenCalled()
    expect(mocks.seats).not.toHaveBeenCalled()
  })
})
